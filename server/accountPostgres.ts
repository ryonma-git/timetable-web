import { neon } from "@neondatabase/serverless";
import type { PutResult, Snapshot, SyncStore } from "./syncStore.js";

type Row = Record<string, unknown>;
function metadata(row: Row) {
  return { version: Number(row.version), updatedAt: new Date(String(row.updated_at)).toISOString(),
    savedAt: new Date(String(row.saved_at)).toISOString(), device: typeof row.device === "string" ? row.device : undefined };
}

export class PostgresAccountStore implements SyncStore {
  readonly kind = "postgres";
  private readonly sql;
  constructor(connectionString: string, private readonly accountKey: string) {
    this.sql = neon(connectionString);
  }

  async get(): Promise<Snapshot | null> {
    const [row] = await this.sql`SELECT version, updated_at, saved_at, device, payload FROM timetable.account_snapshots
      WHERE account_key = ${this.accountKey} ORDER BY version DESC LIMIT 1`;
    return row ? { ...metadata(row), payload: row.payload } : null;
  }

  async put(input: Parameters<SyncStore["put"]>[0]): Promise<PutResult> {
    const sql = this.sql, key = this.accountKey, base = input.baseVersion ?? 0;
    // The account lock covers first creation too. Each statement in Read Committed observes the previous writer.
    const [, saved, current] = await sql.transaction([
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
      sql`WITH saved AS (
        INSERT INTO timetable.account_snapshots(account_key, version, updated_at, device, payload)
        SELECT ${key}, ${base}::integer + 1, ${input.updatedAt}::timestamptz, ${input.device ?? null}, ${JSON.stringify(input.payload)}::jsonb
        WHERE ${base}::integer = (SELECT coalesce(max(version), 0) FROM timetable.account_snapshots WHERE account_key = ${key})
        RETURNING version
      ), pruned AS (
        DELETE FROM timetable.account_snapshots WHERE account_key = ${key} AND version <= (SELECT version - 30 FROM saved)
      ) SELECT version FROM saved`,
      sql`SELECT version, updated_at FROM timetable.account_snapshots WHERE account_key = ${key} ORDER BY version DESC LIMIT 1`,
    ], { isolationLevel: "ReadCommitted" });
    if (saved.length) return { ok: true, version: Number(saved[0].version) };
    return { ok: false, conflict: true, serverVersion: Number(current[0]?.version ?? 0),
      updatedAt: current[0] ? new Date(current[0].updated_at).toISOString() : "" };
  }

  async listVersions(limit = 30) {
    const rows = await this.sql`SELECT version, updated_at, saved_at, device FROM timetable.account_snapshots
      WHERE account_key = ${this.accountKey} ORDER BY version DESC LIMIT ${limit}`;
    return rows.map(metadata);
  }

  async getVersion(version: number): Promise<Snapshot | null> {
    const [row] = await this.sql`SELECT version, updated_at, saved_at, device, payload FROM timetable.account_snapshots
      WHERE account_key = ${this.accountKey} AND version = ${version}`;
    return row ? { ...metadata(row), payload: row.payload } : null;
  }
}
