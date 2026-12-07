import type { TimetableFile } from "./timetableFile";
import { normalizeActiveSemester } from "./timetableSnapshot";
import { SyncError, validateSnapshotPayload, type RemoteSnapshot, type PushResult } from "./timetableSync";

export type SyncState = "idle" | "checking" | "pulling" | "pushing" | "pending" | "synced" | "offline" | "error" | "conflict";
export interface SyncConflict { local: TimetableFile; remote: RemoteSnapshot | null }
export interface SyncStatus {
  state: SyncState; message: string; reachable: boolean | null; authenticated: boolean | null;
  serverVersion: number; lastSyncedAt: string | null; hasPending: boolean; localPersisted: boolean;
  conflict: SyncConflict | null; hasRecoveryCopies: boolean;
}
interface Journal {
  version: number; acknowledged: string | null; pending: TimetableFile | null;
  conflict: SyncConflict | null; backups: Array<{ savedAt: string; local: TimetableFile; remote: RemoteSnapshot | null }>;
}
interface Options {
  storage: Pick<Storage, "getItem" | "setItem">; key: string; initialLocal?: TimetableFile | null;
  pull: () => Promise<RemoteSnapshot | null>;
  push: (file: TimetableFile, version: number) => Promise<PushResult>;
  apply: (file: TimetableFile) => void | Promise<void>;
  changed: (status: SyncStatus) => void;
}

/** Content identity, independent of client clock and object key ordering. */
export function snapshotContent(file: TimetableFile): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
      .filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
    return value;
  };
  const normalized = normalizeActiveSemester(file);
  return JSON.stringify(canonical({ ...normalized, subjects: normalized.subjects ?? [],
    meta: { ...normalized.meta, mode: normalized.meta.mode ?? "single_subject", updatedAt: undefined } }));
}

/** Serialized synchronization with a durable outbox and explicit conflict resolution. */
export class SyncEngine {
  private journal: Journal = { version: 0, acknowledged: null, pending: null, conflict: null, backups: [] };
  private local: TimetableFile | null = null;
  private visible = false;
  private disposed = false;
  private running: Promise<void> | null = null;
  private rerun = false;
  status: SyncStatus = { state: "idle", message: "まだ同期を確認していません", reachable: null, authenticated: null,
    serverVersion: 0, lastSyncedAt: null, hasPending: false, localPersisted: false, conflict: null, hasRecoveryCopies: false };

  constructor(private options: Options) {
    try {
      const raw = options.storage.getItem(options.key);
      if (raw) {
        const saved = JSON.parse(raw) as Journal;
        if (Number.isSafeInteger(saved.version) && saved.version >= 0 && Array.isArray(saved.backups) &&
          (saved.acknowledged === null || typeof saved.acknowledged === "string") &&
          (!saved.pending || validateSnapshotPayload(saved.pending).ok)) this.journal = saved;
      }
    } catch { /* Existing autosave remains available; an unreadable journal is not a trusted baseline. */ }
    this.local = this.journal.pending ?? options.initialLocal ?? null;
    this.status = { ...this.status, serverVersion: this.journal.version, conflict: this.journal.conflict, hasRecoveryCopies: this.journal.backups.length > 0,
      hasPending: this.pending(), state: this.journal.conflict ? "conflict" : this.pending() ? "pending" : "idle" };
  }

  dispose() { this.disposed = true; }
  get localSnapshot() { return this.local; }
  get recoveryCopies() { return this.journal.backups; }
  private pending() { return !!this.local && snapshotContent(this.local) !== this.journal.acknowledged; }
  private emit(patch: Partial<SyncStatus> = {}) {
    if (this.disposed) return;
    this.status = { ...this.status, ...patch, hasPending: this.pending(), conflict: this.journal.conflict, hasRecoveryCopies: this.journal.backups.length > 0 };
    this.options.changed(this.status);
  }
  private save(required = false) {
    this.journal.pending = this.pending() ? this.local : null;
    try {
      this.options.storage.setItem(this.options.key, JSON.stringify(this.journal));
      this.status.localPersisted = true;
    } catch {
      this.status.localPersisted = false;
      if (required) throw new SyncError("local_storage", "競合コピーを端末に保管できません。ファイルを書き出してから再試行してください");
    }
  }
  setLocal(file: TimetableFile) {
    if (this.disposed) return;
    this.visible = true;
    if (this.local && snapshotContent(this.local) === snapshotContent(file)) return;
    this.local = file;
    if (this.journal.conflict) this.journal.conflict = { ...this.journal.conflict, local: file };
    this.save();
    this.emit({ state: this.journal.conflict ? "conflict" : this.pending() ? "pending" : this.status.state,
      message: this.journal.conflict ? "双方に変更があります。使う内容を選んでください" : "この端末の変更を送信待ちです" });
    if (this.running) this.rerun = true;
  }
  private async showLocal() {
    if (this.local && !this.visible && !this.disposed) {
      this.visible = true;
      await this.options.apply(this.local);
    }
  }
  private acknowledge(file: TimetableFile, version: number) {
    this.journal.version = version;
    this.journal.acknowledged = snapshotContent(file);
    this.journal.conflict = null;
    this.save();
    this.emit({ serverVersion: version, lastSyncedAt: new Date().toISOString(),
      state: this.pending() ? "pending" : "synced", message: this.pending() ? "続きの変更を送信待ちです" : "サーバへの反映を確認しました" });
  }
  private async conflict(remote: RemoteSnapshot | null) {
    if (!this.local) return;
    this.journal.conflict = { local: this.local, remote };
    this.save();
    this.emit({ state: "conflict", serverVersion: remote?.version ?? 0,
      message: "この端末とサーバの内容が異なります。双方を保管してから、使う内容を選びます" });
    await this.showLocal();
  }
  private fail(error: unknown) {
    const code = error instanceof SyncError ? error.code : "unknown";
    this.save();
    this.emit({ state: code === "offline" || code === "timeout" ? "offline" : "error",
      reachable: code === "offline" || code === "timeout" ? false : code === "local_storage" ? this.status.reachable : true,
      authenticated: code === "unauthorized" ? false : code === "invalid_snapshot" ? true : this.status.authenticated,
      message: error instanceof Error ? error.message : "同期に失敗しました。内容を保持して再試行できます" });
  }
  async sync(): Promise<void> {
    if (this.disposed) return;
    if (this.running) { this.rerun = true; return this.running; }
    this.running = (async () => {
      do {
        this.rerun = false;
        try { await this.reconcile(); }
        catch (error) {
          if (!this.disposed) { this.fail(error); await this.showLocal(); }
          break;
        }
      } while (this.rerun && !this.disposed && !this.journal.conflict);
    })().finally(() => { this.running = null; });
    return this.running;
  }
  private async reconcile() {
    this.emit({ state: "pulling", message: "サーバへの接続とデータを確認しています" });
    const remote = await this.options.pull();
    if (this.disposed) return;
    this.emit({ reachable: true, authenticated: true, serverVersion: remote?.version ?? 0 });
    if (this.journal.conflict) { await this.conflict(remote); return; }
    if (!this.local) {
      if (!remote) { this.emit({ state: "idle", message: "接続・認証は確認できました。サーバにはまだデータがありません" }); return; }
      this.local = remote.payload;
      this.acknowledge(remote.payload, remote.version);
      await this.showLocal();
      return;
    }
    if (remote && snapshotContent(remote.payload) === snapshotContent(this.local)) {
      this.acknowledge(this.local, remote.version);
      await this.showLocal();
      return;
    }
    if (!this.pending() && remote) {
      this.local = remote.payload;
      this.acknowledge(remote.payload, remote.version);
      this.visible = true;
      await this.options.apply(remote.payload);
      return;
    }
    if ((remote?.version ?? 0) !== this.journal.version) { await this.conflict(remote); return; }
    if (!this.pending()) {
      // A previously populated server becoming empty is a recovery choice, not a successful sync.
      await this.conflict(remote); return;
    }
    await this.showLocal();
    await this.send(this.journal.version);
  }
  private async send(baseVersion: number) {
    if (!this.local || this.disposed) return;
    const sent = this.local;
    this.save();
    this.emit({ state: "pushing", message: "この端末の変更を送信しています" });
    const result = await this.options.push(sent, baseVersion);
    if (this.disposed) return;
    if (!result.ok) {
      const remote = await this.options.pull();
      if (!this.disposed) await this.conflict(remote);
      return;
    }
    this.acknowledge(sent, result.version);
    if (this.pending()) this.rerun = true;
  }
  async resolve(choice: "local" | "remote") {
    if (this.running || !this.journal.conflict || this.disposed) return;
    const chosen = this.journal.conflict;
    const localAtChoice = this.local && snapshotContent(this.local);
    this.running = (async () => {
      try {
        this.emit({ state: "checking", message: "選択前のサーバ版を確認しています" });
        const remote = await this.options.pull();
        if (this.disposed) return;
        if ((remote?.version ?? 0) !== (chosen.remote?.version ?? 0) ||
          localAtChoice !== (this.local && snapshotContent(this.local))) {
          await this.conflict(remote); return;
        }
        if (choice === "remote" && !remote) { await this.conflict(remote); return; }
        // Commit the recovery copies before replacing either side. Quota failures block replacement.
        this.journal.backups.push({ savedAt: new Date().toISOString(), local: this.local!, remote });
        this.save(true);
        if (choice === "remote" && remote) {
          this.local = remote.payload;
          this.acknowledge(remote.payload, remote.version);
          this.visible = true;
          await this.options.apply(remote.payload);
        } else {
          // Persist the reviewed base so a failed PUT can retry on reconnect without losing consent,
          // but any subsequent remote edit still produces a new conflict.
          this.journal.version = remote?.version ?? 0;
          this.journal.acknowledged = remote ? snapshotContent(remote.payload) : null;
          this.journal.conflict = null;
          this.save(true);
          await this.send(this.journal.version);
        }
      } catch (error) { if (!this.disposed) this.fail(error); }
    })().finally(() => { this.running = null; });
    await this.running;
    if (this.pending() && !this.journal.conflict && this.status.state === "pending") await this.sync();
  }
}
