import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../timetableSync", () => ({ getSyncConfig: () => ({ serverUrl: "https://synthetic.example", token: "synthetic-owner-token" }) }));
import { getRefreshState, refreshApiAvailable, runRefreshCheck } from "../teachingPlanRefresh";
beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => vi.unstubAllGlobals());
describe("administrative teaching plan acquisition", () => {
  it("uses the configured personal server and authorization; only run uses POST", async () => {
    vi.mocked(fetch).mockImplementation(async () => Response.json({ ok: true, cards: [] }));
    await expect(refreshApiAvailable()).resolves.toBe(true);
    await getRefreshState();
    await runRefreshCheck();
    expect(vi.mocked(fetch).mock.calls.map(([url, init]) => ({ url, method: init?.method, headers: init?.headers }))).toEqual([
      { url: "https://synthetic.example/api/refresh/health", method: "GET", headers: { "x-sync-token": "synthetic-owner-token" } },
      { url: "https://synthetic.example/api/refresh/sources", method: "GET", headers: { "x-sync-token": "synthetic-owner-token" } },
      { url: "https://synthetic.example/api/refresh/run", method: "POST", headers: { "x-sync-token": "synthetic-owner-token" } },
    ]);
  });
  it("explains missing administrator authorization without treating it as an empty result", async () => {
    vi.mocked(fetch).mockImplementation(async () => Response.json({ error: "unauthorized" }, { status: 401 }));
    await expect(getRefreshState()).rejects.toThrow("接続トークン");
    await expect(refreshApiAvailable()).resolves.toBe(false);
  });
});
