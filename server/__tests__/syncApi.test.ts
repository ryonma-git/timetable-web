import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const store = vi.hoisted(() => ({ kind: "synthetic", get: vi.fn(), put: vi.fn(), listVersions: vi.fn() }));
vi.mock("../syncStore", () => ({ getSyncStore: () => store }));
import { handleSync } from "../syncApi";
const file = { format: "timetable-app/v1", meta: { title: "synthetic", updatedAt: "2026-01-01T00:00:00Z" }, base: [], ops: [] };
beforeEach(() => { vi.stubEnv("SYNC_TOKEN", "synthetic-test-token"); store.get.mockReset().mockResolvedValue(null); store.put.mockReset().mockResolvedValue({ ok: true, version: 1 }); });
afterEach(() => vi.unstubAllEnvs());
const put = (body: unknown, token = "synthetic-test-token") => handleSync({ method: "PUT", pathname: "/snapshot", token, isLocal: false, body: async () => body });
describe("sync API contract", () => {
  it("requires authentication before accepting a write", async () => {
    expect((await put({ payload: file, updatedAt: file.meta.updatedAt, baseVersion: 0 }, "wrong")).status).toBe(401);
    expect(store.put).not.toHaveBeenCalled();
  });
  it("requires an explicit nonnegative edit base and a valid timestamp", async () => {
    for (const baseVersion of [undefined, null, -1, 1.5, "1"]) expect((await put({ payload: file, updatedAt: file.meta.updatedAt, baseVersion })).status).toBe(400);
    expect((await put({ payload: file, updatedAt: "invalid", baseVersion: 0 })).status).toBe(400);
    expect(store.put).not.toHaveBeenCalled();
  });
  it("rejects malformed snapshots rather than poisoning every connected client", async () => {
    for (const payload of [null, {}, { ...file, base: [{}] }, { ...file, ops: [{}] }, { ...file, semesters: [{}] }]) {
      expect((await put({ payload, updatedAt: file.meta.updatedAt, baseVersion: 0 })).status).toBe(400);
    }
    expect(store.put).not.toHaveBeenCalled();
  });
  it("accepts a valid synthetic snapshot and propagates a concurrent write conflict", async () => {
    expect((await put({ payload: file, updatedAt: file.meta.updatedAt, baseVersion: 0 })).status).toBe(200);
    store.put.mockResolvedValue({ ok: false, conflict: true, serverVersion: 2, updatedAt: file.meta.updatedAt });
    expect(await put({ payload: file, updatedAt: file.meta.updatedAt, baseVersion: 1 })).toMatchObject({ status: 409, json: { serverVersion: 2 } });
  });
  it("returns a bounded actionable error instead of an unhandled storage exception", async () => {
    store.put.mockRejectedValue(new Error("sync_storage_busy"));
    expect(await put({ payload: file, updatedAt: file.meta.updatedAt, baseVersion: 0 })).toEqual({ status: 503, json: { error: "storage_busy" } });
  });
  it("does not expose bootstrap credentials to nonlocal callers", async () => {
    expect(await handleSync({ method: "GET", pathname: "/bootstrap-token", token: null, isLocal: false, body: async () => null })).toEqual({ status: 403, json: { error: "local_only" } });
  });
});
