import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCAL_META_KEY, LOCAL_SNAPSHOT_KEY, LocalSnapshotWriter, listLocalRecoveryCopies, saveLocalSnapshot } from "../localAutosave";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return { get length() { return values.size; }, clear: () => values.clear(),
    getItem: key => values.get(key) ?? null, key: i => [...values.keys()][i] ?? null,
    removeItem: key => { values.delete(key); }, setItem: (key, value) => { values.set(key, value); } };
}
const meta = { title: "架空時間割", filename: "test.timetable", savedAt: "2026-11-17T00:00:00Z" };
afterEach(() => vi.unstubAllGlobals());

describe("cross-tab autosave", () => {
  it("keeps the first saved document and preserves a stale tab's edits separately", () => {
    const storage = memoryStorage(); storage.setItem(LOCAL_SNAPSHOT_KEY, "original");
    const a = new LocalSnapshotWriter(storage, "a"), b = new LocalSnapshotWriter(storage, "b");
    expect(a.save("edit-A", meta, true)).toBe("saved");
    expect(b.save("edit-B", meta, true)).toBe("conflict");
    expect(storage.getItem(LOCAL_SNAPSHOT_KEY)).toBe("edit-A");
    expect(listLocalRecoveryCopies(storage).map(x => x.data)).toEqual(["edit-B"]);
    expect(b.save("edit-B-newer", meta, true)).toBe("conflict");
    expect(listLocalRecoveryCopies(storage)[0].data).toBe("edit-B-newer");
    expect(storage.getItem(LOCAL_SNAPSHOT_KEY)).toBe("edit-A");
  });
  it("does not let a backgrounded tab overwrite a deletion or a new document", () => {
    const storage = memoryStorage(), writer = new LocalSnapshotWriter(storage, "a");
    writer.save("old", meta, true);
    storage.removeItem(LOCAL_SNAPSHOT_KEY);
    expect(writer.observeExternalChange(null)).toBe(true);
    expect(writer.save("old", meta, true)).toBe("conflict");
    expect(storage.getItem(LOCAL_SNAPSHOT_KEY)).toBeNull();
  });
  it("accepts a new baseline only through an explicitly opened document", () => {
    const storage = memoryStorage(); storage.setItem(LOCAL_SNAPSHOT_KEY, "latest");
    const writer = new LocalSnapshotWriter(storage, "opened");
    expect(writer.save("explicitly-imported", meta, true)).toBe("saved");
    expect(JSON.parse(storage.getItem(LOCAL_META_KEY)!)).toEqual(meta);
  });
  it("keeps a per-tab recovery journal when Web Locks are unavailable", async () => {
    vi.stubGlobal("navigator", {});
    const storage = memoryStorage(), writer = new LocalSnapshotWriter(storage, "a");
    await saveLocalSnapshot(writer, "pending", meta);
    expect(listLocalRecoveryCopies(storage)[0].data).toBe("pending");
  });
  it("serializes competing writers under Web Locks and cancels stale document saves", async () => {
    let queue = Promise.resolve();
    vi.stubGlobal("navigator", { locks: { request: (_: string, fn: () => unknown) => {
      const next = queue.then(fn); queue = next.then(() => {}); return next;
    } } });
    const storage = memoryStorage(), a = new LocalSnapshotWriter(storage, "a"), b = new LocalSnapshotWriter(storage, "b");
    expect(await Promise.all([saveLocalSnapshot(a, "A", meta), saveLocalSnapshot(b, "B", meta)])).toEqual(["saved", "conflict"]);
    expect(await saveLocalSnapshot(a, "abandoned", meta, () => false)).toBeNull();
    expect(storage.getItem(LOCAL_SNAPSHOT_KEY)).toBe("A");
  });
  it("propagates quota failure without claiming persistence or overwriting another tab", () => {
    const storage = memoryStorage(), stale = new LocalSnapshotWriter(storage, "stale");
    storage.setItem(LOCAL_SNAPSHOT_KEY, "other");
    storage.setItem = () => { throw new Error("QuotaExceededError"); };
    expect(() => stale.save("mine", meta, true)).toThrow("QuotaExceeded");
    expect(storage.getItem(LOCAL_SNAPSHOT_KEY)).toBe("other");
    expect(stale.hasConflict).toBe(true);
  });
  it("keeps conflict observable when an external-change recovery copy exceeds quota", () => {
    const storage = memoryStorage(); storage.setItem(LOCAL_SNAPSHOT_KEY, "initial");
    const writer = new LocalSnapshotWriter(storage, "stale");
    storage.setItem(LOCAL_SNAPSHOT_KEY, "other-tab");
    expect(writer.observeExternalChange(storage.getItem(LOCAL_SNAPSHOT_KEY))).toBe(true);
    storage.setItem = () => { throw new Error("QuotaExceededError"); };
    expect(() => writer.preserve("local-unsaved", meta)).toThrow("QuotaExceeded");
    expect(writer.hasConflict).toBe(true);
  });
  it("retains the pre-request baseline for automatic loads instead of adopting another tab's save", async () => {
    const storage = memoryStorage(); storage.setItem(LOCAL_SNAPSHOT_KEY, "initial");
    const beforeNetwork = new LocalSnapshotWriter(storage, "automatic");
    storage.setItem(LOCAL_SNAPSHOT_KEY, "other-tab-latest");
    expect(beforeNetwork.observeExternalChange(storage.getItem(LOCAL_SNAPSHOT_KEY))).toBe(true);
    expect(beforeNetwork.save("server-response", meta, true)).toBe("conflict");
    expect(storage.getItem(LOCAL_SNAPSHOT_KEY)).toBe("other-tab-latest");
    // A fresh writer is allowed only for an explicit user-selected replacement.
    const explicitlyOpened = new LocalSnapshotWriter(storage, "explicit");
    expect(explicitlyOpened.save("chosen-file", meta, true)).toBe("saved");
    expect(listLocalRecoveryCopies(storage)[0].data).toBe("server-response");
  });
});
