import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const stored = new Map<string, string>();
beforeEach(() => {
  vi.resetModules(); stored.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) });
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected external request"); }));
});
afterEach(() => vi.unstubAllGlobals());
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const snapshot = (id: string, second = 0) => ({ id, name: "timetable_data.timetable", createdTime: `2026-11-17T00:00:${String(second).padStart(2, "0")}Z`, modifiedTime: "2026-11-17T00:00:00Z", size: "100", version: "1" });
const content = (title: string) => JSON.stringify({ format: "timetable-app/v1", version: "1.0", meta: { title, createdAt: "2026-11-17T00:00:00Z", updatedAt: "2026-11-17T00:00:00Z" }, base: [], ops: [] });
const event = { uid: "existing-slot", summary: "Synthetic", start: { date: "2026-11-17" }, end: { date: "2026-11-18" } };

describe("safe Google backup and calendar failures", () => {
  it("stops calendar insertion and both deletion modes when listing fails", async () => {
    const drive = await import("../googleDrive");
    drive.persistToken("synthetic", Date.now() + 3600000);
    vi.mocked(fetch).mockImplementation(async () => json({ error: "temporary" }, 503));
    await expect(drive.insertCalendarEvents([event])).rejects.toThrow("一覧取得");
    await expect(drive.deleteCalendarEvents()).rejects.toThrow("一覧取得");
    await expect(drive.deleteCalendarEventsInRange("primary", "2026-11-17T00:00:00Z", "2026-11-18T00:00:00Z")).rejects.toThrow("一覧取得");
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });
  it("does not delete a partial first page when the next page fails", async () => {
    const drive = await import("../googleDrive");
    drive.persistToken("synthetic", Date.now() + 3600000);
    vi.mocked(fetch).mockResolvedValueOnce(json({ items: [{ id: "must-remain" }], nextPageToken: "next" })).mockResolvedValueOnce(json({}, 401));
    await expect(drive.deleteCalendarEvents()).rejects.toThrow("401");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("serializes saves and preserves both immutable snapshots without PATCH", async () => {
    const drive = await import("../googleDrive");
    drive.persistToken("synthetic", Date.now() + 3600000);
    const saved: string[] = [];
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const firstStarted = new Promise<void>(r => { started = r; });
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      if (init?.method === "GET") return json({ files: saved.map((_, i) => snapshot(`file-${i}`, i)).reverse() });
      expect(init?.method).toBe("POST");
      if (saved.length === 0) { started(); await gate; }
      const id = `file-${saved.length}`; saved.push(String(init?.body)); return json({ id });
    });
    const first = drive.uploadToDrive(content("older"));
    await firstStarted;
    const second = drive.uploadToDrive(content("newer"));
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(2);
    release();
    await expect(first).resolves.toBe("file-0");
    await expect(second).resolves.toBe("file-1");
    expect(saved).toHaveLength(2);
    expect(saved[0]).toContain("older"); expect(saved[1]).toContain("newer");
  });
  it("refuses a stale remote head even when another tab updates localStorage", async () => {
    stored.set("gdrive_snapshot_baseline_v1", JSON.stringify({ id: "old-head", version: "1" }));
    const drive = await import("../googleDrive");
    drive.persistToken("synthetic", Date.now() + 3600000);
    stored.set("gdrive_snapshot_baseline_v1", "other-tab-head");
    vi.mocked(fetch).mockResolvedValueOnce(json({ files: [snapshot("other-tab-head")] })).mockResolvedValueOnce(json({ id: "other-tab-head", version: "1" }))
      .mockResolvedValueOnce(new Response(content("remote-new"))).mockResolvedValueOnce(json({ id: "other-tab-head", version: "1" }));
    await expect(drive.uploadToDrive(content("local-old"))).rejects.toBeInstanceOf(drive.DriveConflictError);
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
  });
  it("reads a chosen valid snapshot before accepting edits based on it", async () => {
    const drive = await import("../googleDrive");
    drive.persistToken("synthetic", Date.now() + 3600000);
    vi.mocked(fetch).mockResolvedValueOnce(json({ id: "loaded-id", version: "1" })).mockResolvedValueOnce(new Response(content("loaded")))
      .mockResolvedValueOnce(json({ id: "loaded-id", version: "1" }))
      .mockResolvedValueOnce(json({ files: [snapshot("loaded-id")] }))
      .mockResolvedValueOnce(json({ id: "saved-id" }))
      .mockResolvedValueOnce(json({ files: [snapshot("saved-id", 1), snapshot("loaded-id")] }));
    await drive.downloadFromDrive("loaded-id");
    await expect(drive.uploadToDrive(content("edited"))).resolves.toBe("saved-id");
    expect(JSON.parse(stored.get("gdrive_snapshot_baseline_v1")!)).toEqual({ id: "saved-id", version: "1" });
  });
  it("reports a simultaneous cloud save as conflict but leaves its own saved snapshot intact", async () => {
    const drive = await import("../googleDrive");
    drive.persistToken("synthetic", Date.now() + 3600000);
    vi.mocked(fetch).mockResolvedValueOnce(json({ files: [] })).mockResolvedValueOnce(json({ id: "mine" }))
      .mockResolvedValueOnce(json({ files: [snapshot("other", 1), snapshot("mine")] }));
    await expect(drive.uploadToDrive(content("mine"))).rejects.toBeInstanceOf(drive.DriveConflictError);
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST", "GET"]);
  });
  it("lists prior backups across pages in deterministic order and excludes incomplete metadata", async () => {
    const drive = await import("../googleDrive");
    drive.persistToken("synthetic", Date.now() + 3600000);
    vi.mocked(fetch).mockResolvedValueOnce(json({ files: [snapshot("b", 2), { id: "incomplete" }], nextPageToken: "next" }))
      .mockResolvedValueOnce(json({ files: [snapshot("a", 2), snapshot("old", 1)] }));
    expect((await drive.listDriveSnapshots()).map(f => f.id)).toEqual(["b", "a", "old"]);
  });
  it("detects legacy clients updating the same file ID and puts their newer modification first", async () => {
    stored.set("gdrive_snapshot_baseline_v1", JSON.stringify({ id: "legacy", version: "1" }));
    const drive = await import("../googleDrive");
    drive.persistToken("synthetic", Date.now() + 3600000);
    const legacy = { ...snapshot("legacy"), createdTime: "2026-01-01T00:00:00Z", modifiedTime: "2026-11-17T00:01:00Z", version: "2" };
    vi.mocked(fetch).mockResolvedValueOnce(json({ files: [snapshot("new-snapshot", 1), legacy] }))
      .mockResolvedValueOnce(json({ id: "legacy", version: "2" })).mockResolvedValueOnce(new Response(content("legacy-updated")))
      .mockResolvedValueOnce(json({ id: "legacy", version: "2" }));
    await expect(drive.uploadToDrive(content("stale-local"))).rejects.toBeInstanceOf(drive.DriveConflictError);
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
  });
  it("does not adopt content when a legacy file changes while downloading", async () => {
    const drive = await import("../googleDrive");
    drive.persistToken("synthetic", Date.now() + 3600000);
    vi.mocked(fetch).mockResolvedValueOnce(json({ id: "legacy", version: "1" }))
      .mockResolvedValueOnce(new Response(content("mid-change"))).mockResolvedValueOnce(json({ id: "legacy", version: "2" }));
    await expect(drive.downloadFromDrive("legacy")).rejects.toBeInstanceOf(drive.DriveConflictError);
    expect(stored.has("gdrive_snapshot_baseline_v1")).toBe(false);
  });
});
