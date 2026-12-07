import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FileSyncStore, KvSyncStore, KV_PUT_SCRIPT } from "../syncStore";
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); vi.unstubAllGlobals(); });
async function storePair() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "timetable-sync-test-")); dirs.push(dir);
  return { dir, a: new FileSyncStore(dir), b: new FileSyncStore(dir) };
}
describe("atomic sync storage", () => {
  it("accepts only one concurrent writer based on the same version, across store instances", async () => {
    const { a, b } = await storePair();
    for (let baseVersion = 0; baseVersion < 10; baseVersion++) {
      const results = await Promise.all([a, b].map((store, i) => store.put({ payload: { synthetic: i }, updatedAt: "2026-01-01T00:00:00Z", baseVersion })));
      expect(results.filter(r => r.ok)).toHaveLength(1);
      expect(results.filter(r => !r.ok)).toHaveLength(1);
      const current = await a.get();
      expect(current?.version).toBe(baseVersion + 1);
      expect(await a.getVersion(baseVersion + 1)).toEqual(current);
    }
    expect(await a.listVersions()).toHaveLength(10);
  });
  it("does not treat corrupt current data as an empty store or overwrite version 1", async () => {
    const { a, dir } = await storePair();
    await writeFile(path.join(dir, "snapshot.json"), "corrupt-synthetic");
    await expect(a.put({ payload: {}, updatedAt: "2026-01-01T00:00:00Z", baseVersion: 0 })).rejects.toThrow();
    expect(await readFile(path.join(dir, "snapshot.json"), "utf8")).toBe("corrupt-synthetic");
  });
  it("retains recovery history after successful sequential writes and prunes to 30", async () => {
    const { a } = await storePair();
    for (let baseVersion = 0; baseVersion < 32; baseVersion++) await a.put({ payload: { synthetic: baseVersion }, updatedAt: "2026-01-01T00:00:00Z", baseVersion });
    const versions = await a.listVersions();
    expect(versions).toHaveLength(30); expect(versions[0].version).toBe(32); expect(versions[29].version).toBe(3);
  });
  it("uses one atomic Redis EVAL instead of separate read/compare/write requests", async () => {
    const requests: unknown[][] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ result: JSON.stringify({ ok: false, conflict: true, serverVersion: 2, updatedAt: "2026-01-01T00:00:00Z" }) }));
    }));
    const store = new KvSyncStore("https://synthetic.invalid", "synthetic");
    const result = await store.put({ payload: { synthetic: true }, updatedAt: "2026-01-01T00:00:00Z", baseVersion: 1 });
    expect(result).toMatchObject({ ok: false, serverVersion: 2 });
    expect(requests).toHaveLength(1);
    expect(requests[0].slice(0, 7)).toEqual(["EVAL", KV_PUT_SCRIPT, 4, "tt:snapshot", "tt:index", "tt:v2", "tt:v0"]);
    expect(JSON.parse(requests[0][7] as string).baseVersion).toBe(1);
    expect(requests[0][9]).toBe(JSON.stringify({ synthetic: true }));
  });
  it("surfaces Redis command errors rather than acknowledging a failed write", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "synthetic command error" }))));
    await expect(new KvSyncStore("https://synthetic.invalid", "synthetic").put({ payload: {}, updatedAt: "2026-01-01T00:00:00Z", baseVersion: 0 })).rejects.toThrow("KV command failed");
  });
});
