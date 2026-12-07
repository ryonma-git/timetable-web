import { afterEach, describe, expect, it, vi } from "vitest";
import { getBaseVersion, pullSnapshot, pushSnapshot, setBaseVersion, syncRequest, syncStorageKey } from "../timetableSync";
const cfg = { enabled: true, serverUrl: "https://synthetic.invalid", token: "synthetic", device: "test" };
const file = { format: "timetable-app/v1", meta: { title: "synthetic", updatedAt: "2026-01-01T00:00:00Z" }, base: [], ops: [] } as any;
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
describe("sync transport", () => {
  it("does not advance the edit base when a snapshot is merely fetched", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v) });
    setBaseVersion(1, cfg);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ version: 2, updatedAt: file.meta.updatedAt, payload: file }))));
    expect((await pullSnapshot(cfg))?.version).toBe(2);
    expect(getBaseVersion(cfg)).toBe(1);
  });
  it("captures URL, token and explicit base revision in a PUT", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ version: 3 })));
    vi.stubGlobal("fetch", fetch);
    await pushSnapshot(file, 2, cfg);
    const [url, request] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://synthetic.invalid/api/sync/snapshot");
    expect(JSON.parse(request.body as string).baseVersion).toBe(2);
    expect(request.headers).toMatchObject({ "x-sync-token": "synthetic" });
  });
  it("keeps legacy credentials off account requests, scopes journals and explains a platform payload limit", async () => {
    const account = { ...cfg, accountId: "test-account" };
    const fetch = vi.fn(async () => new Response("FUNCTION_PAYLOAD_TOO_LARGE", { status: 413 }));
    vi.stubGlobal("fetch", fetch);
    await expect(pushSnapshot(file, 0, account)).rejects.toMatchObject({ code: "too_large" });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/account/snapshot");
    expect(init.headers).not.toHaveProperty("x-sync-token");
    expect(init.headers).toHaveProperty("x-timetable-account", "test-account");
    expect(syncStorageKey(account)).not.toBe(syncStorageKey({ ...account, accountId: "second-account" }));
  });
  it("isolates durable sync state by endpoint", () => {
    expect(syncStorageKey(cfg)).not.toBe(syncStorageKey({ ...cfg, serverUrl: "https://other.invalid" }));
  });
  it("rejects a semesters-only snapshot that loadTimetableFile cannot consume", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ version: 1, payload: { ...file, base: undefined, semesters: [{}] } }))));
    await expect(pullSnapshot(cfg)).rejects.toMatchObject({ code: "invalid_snapshot" });
  });
  it("bounds unavailable server requests with an actionable timeout", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))))));
    const request = syncRequest("/snapshot", {}, cfg);
    const assertion = expect(request).rejects.toMatchObject({ code: "timeout" });
    await vi.advanceTimersByTimeAsync(10_000); await assertion;
  });
});
