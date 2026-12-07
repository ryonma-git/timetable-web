import { describe, expect, it, vi } from "vitest";
import { SyncEngine, snapshotContent } from "../syncEngine";
import { SyncError, type RemoteSnapshot } from "../timetableSync";
import type { TimetableFile } from "../timetableFile";

const file = (name: string, updatedAt = "2026-01-01T00:00:00Z") => ({
  format: "timetable-app/v1", meta: { title: name, updatedAt }, base: [], ops: [],
}) as unknown as TimetableFile;
const remote = (payload: TimetableFile, version: number): RemoteSnapshot => ({ payload, version, updatedAt: payload.meta.updatedAt });
const deferred = <T>() => { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
function setup(initial: TimetableFile | null = null, server: RemoteSnapshot | null = null, existing = new Map<string, string>()) {
  const applied: TimetableFile[] = [];
  const storage = { getItem: (k: string) => existing.get(k) ?? null, setItem: (k: string, v: string) => { existing.set(k, v); } };
  const state = { server, offline: false };
  const pull = vi.fn(async () => { if (state.offline) throw new SyncError("offline", "offline"); return state.server; });
  const push = vi.fn(async (payload: TimetableFile, version: number) => {
    if (state.offline) throw new SyncError("offline", "offline");
    if (version !== (state.server?.version ?? 0)) return { ok: false as const, conflict: true as const, serverVersion: state.server!.version, updatedAt: state.server!.updatedAt };
    state.server = remote(payload, version + 1);
    return { ok: true as const, version: version + 1 };
  });
  const options = { storage, key: "test", initialLocal: initial, pull, push, apply: (f: TimetableFile) => { applied.push(f); }, changed: vi.fn() };
  const engine = new SyncEngine(options);
  return { engine, state, storage, existing, applied, pull, push, options };
}

describe("durable sync reconciliation", () => {
  it("does not advance the edit base after fetching another device's update", async () => {
    const h = setup(file("base"), remote(file("base"), 1));
    await h.engine.sync();
    h.engine.setLocal(file("local edit"));
    h.state.server = remote(file("remote edit"), 2);
    await h.engine.sync();
    expect(h.push).not.toHaveBeenCalled();
    expect(h.engine.status.state).toBe("conflict");
    expect(h.engine.localSnapshot?.meta.title).toBe("local edit");
    expect(h.state.server.payload.meta.title).toBe("remote edit");
  });
  it("uses versions, not client clocks, to apply a clean remote Undo", async () => {
    const h = setup(file("edit", "2026-06-01T00:00:00Z"), remote(file("edit", "2026-06-01T00:00:00Z"), 1));
    await h.engine.sync();
    h.state.server = remote(file("undo", "2025-01-01T00:00:00Z"), 2);
    await h.engine.sync();
    expect(h.engine.localSnapshot?.meta.title).toBe("undo");
    expect(h.engine.status.serverVersion).toBe(2);
  });
  it("sends changed operations even when operation count and updatedAt are unchanged", async () => {
    const a = { ...file("t"), ops: [{ op: "synthetic-A" }] } as unknown as TimetableFile;
    const b = { ...file("t"), ops: [{ op: "synthetic-B" }] } as unknown as TimetableFile;
    const h = setup(a, remote(a, 1)); await h.engine.sync();
    h.engine.setLocal(b); await h.engine.sync();
    expect(h.push).toHaveBeenCalledWith(b, 1);
    expect(h.state.server?.payload.ops).toEqual(b.ops);
  });
  it("retains edits made during a PUT and sends them after its acknowledgement", async () => {
    const h = setup(file("base"), remote(file("base"), 1)); await h.engine.sync();
    h.engine.setLocal(file("first"));
    const gate = deferred<void>();
    const normalPush = h.push.getMockImplementation()!;
    h.push.mockImplementationOnce(async (payload, version) => { await gate.promise; return normalPush(payload, version); });
    const run = h.engine.sync();
    await vi.waitFor(() => expect(h.push).toHaveBeenCalledTimes(1));
    h.engine.setLocal(file("second"));
    gate.resolve(); await run;
    expect(h.push).toHaveBeenCalledTimes(2);
    expect(h.state.server?.payload.meta.title).toBe("second");
    expect(h.engine.status.hasPending).toBe(false);
  });
  it("does not replace an edit made while GET was in flight", async () => {
    const h = setup(file("base"), remote(file("base"), 1)); await h.engine.sync();
    const gate = deferred<RemoteSnapshot | null>(); h.pull.mockImplementationOnce(() => gate.promise);
    const run = h.engine.sync();
    h.engine.setLocal(file("local during GET"));
    h.state.server = remote(file("remote"), 2); gate.resolve(h.state.server); await run;
    expect(h.engine.status.state).toBe("conflict");
    expect(h.engine.localSnapshot?.meta.title).toBe("local during GET");
  });
  it("automatically retries a restored local outbox on reconnect", async () => {
    const h = setup(file("restored")); h.state.offline = true;
    await h.engine.sync();
    expect(h.engine.status.hasPending).toBe(true);
    expect(h.engine.status.localPersisted).toBe(true);
    h.state.offline = false; await h.engine.sync();
    expect(h.state.server?.payload.meta.title).toBe("restored");
    expect(h.engine.status.state).toBe("synced");
  });
  it("reloads the durable unsent snapshot instead of an older autosave", async () => {
    const h = setup(file("base"), remote(file("base"), 1)); await h.engine.sync();
    h.engine.setLocal(file("newer pending")); h.engine.dispose();
    const reloaded = new SyncEngine({ ...h.options, initialLocal: file("older autosave") });
    await reloaded.sync();
    expect(h.state.server?.payload.meta.title).toBe("newer pending");
  });
  it("recognizes an accepted PUT after a lost response without overwriting or duplicating it", async () => {
    const h = setup(file("base"), remote(file("base"), 1)); await h.engine.sync();
    h.engine.setLocal(file("edit"));
    const normalPush = h.push.getMockImplementation()!;
    h.push.mockImplementationOnce(async (payload, version) => { await normalPush(payload, version); throw new SyncError("offline", "lost response"); });
    await h.engine.sync(); await h.engine.sync();
    expect(h.push).toHaveBeenCalledTimes(1);
    expect(h.engine.status.hasPending).toBe(false);
    expect(h.engine.status.serverVersion).toBe(2);
  });
  it("archives both copies before explicit remote choice", async () => {
    const h = setup(file("local"), remote(file("remote"), 2)); await h.engine.sync();
    await h.engine.resolve("remote");
    expect(h.engine.recoveryCopies[0].local.meta.title).toBe("local");
    expect(h.engine.recoveryCopies[0].remote?.payload.meta.title).toBe("remote");
    expect(h.engine.localSnapshot?.meta.title).toBe("remote");
    expect(JSON.parse(h.existing.get("test")!).backups).toHaveLength(1);
  });
  it("retries an explicitly selected local copy after a failed PUT without requiring a second choice", async () => {
    const h = setup(file("local"), remote(file("remote"), 2)); await h.engine.sync();
    h.push.mockRejectedValueOnce(new SyncError("offline", "offline"));
    await h.engine.resolve("local");
    expect(h.engine.status.conflict).toBeNull();
    expect(h.engine.status.hasPending).toBe(true);
    await h.engine.sync();
    expect(h.state.server?.payload.meta.title).toBe("local");
    expect(h.engine.recoveryCopies).toHaveLength(1);
  });
  it("requires another choice if the server changed while the conflict dialog was open", async () => {
    const h = setup(file("local"), remote(file("remote"), 2)); await h.engine.sync();
    h.state.server = remote(file("new remote"), 3); await h.engine.resolve("local");
    expect(h.push).not.toHaveBeenCalled();
    expect(h.engine.status.conflict?.remote?.version).toBe(3);
  });
  it("does not discard edits made after choosing remote but before its GET returns", async () => {
    const h = setup(file("local"), remote(file("remote"), 2)); await h.engine.sync();
    const gate = deferred<RemoteSnapshot | null>(); h.pull.mockImplementationOnce(() => gate.promise);
    const run = h.engine.resolve("remote");
    h.engine.setLocal(file("more edits")); gate.resolve(h.state.server); await run;
    expect(h.engine.localSnapshot?.meta.title).toBe("more edits");
    expect(h.engine.status.state).toBe("conflict");
  });
  it("blocks destructive resolution when both recovery copies cannot be persisted", async () => {
    const h = setup(file("local"), remote(file("remote"), 2)); await h.engine.sync();
    h.storage.setItem = () => { throw new Error("quota"); };
    await h.engine.resolve("remote");
    expect(h.engine.localSnapshot?.meta.title).toBe("local");
    expect(h.engine.status.state).toBe("error");
    expect(h.engine.status.localPersisted).toBe(false);
  });
  it("ignores late responses after disabling or changing the connection", async () => {
    const h = setup(null, remote(file("server"), 2));
    const gate = deferred<RemoteSnapshot | null>(); h.pull.mockImplementationOnce(() => gate.promise);
    const run = h.engine.sync(); h.engine.dispose(); gate.resolve(h.state.server); await run;
    expect(h.applied).toEqual([]);
    expect(h.engine.localSnapshot).toBeNull();
  });
  it("compares equivalent JSON independent of key order and save timestamps", () => {
    expect(snapshotContent(file("a", "2026-01-01T00:00:00Z"))).toBe(snapshotContent({ ops: [], base: [], meta: { updatedAt: "later", title: "a" }, format: "timetable-app/v1" } as unknown as TimetableFile));
  });
});
