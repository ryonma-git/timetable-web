import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { config, bootstrap } = vi.hoisted(() => ({
  config: { serverUrl: "https://synthetic.example", token: "synthetic-device-token" },
  bootstrap: vi.fn(),
}));
vi.mock("../timetableSync", () => ({ getSyncConfig: () => ({ ...config }), bootstrapToken: bootstrap, setSyncConfig: (patch: Partial<typeof config>) => Object.assign(config, patch) }));
import { fetchDriveServerStatus, getServerManagedToken, unlinkDriveServer } from "../driveServerAuth";
beforeEach(() => { vi.stubGlobal("fetch", vi.fn()); config.serverUrl = "https://synthetic.example"; config.token = "synthetic-device-token"; bootstrap.mockReset(); });
afterEach(() => vi.unstubAllGlobals());
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

describe("Drive server connection", () => {
  it("uses the selected synchronization server and device token", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ access_token: "synthetic-google-token", expires_in: 3600 }));
    await getServerManagedToken();
    expect(fetch).toHaveBeenCalledWith("https://synthetic.example/api/drive/token", expect.objectContaining({
      headers: { "x-sync-token": "synthetic-device-token" },
    }));
    config.serverUrl = "https://other-synthetic.example";
    await getServerManagedToken();
    expect(vi.mocked(fetch).mock.calls[1][0]).toBe("https://other-synthetic.example/api/drive/token");
  });
  it("rechecks a previously missing server link", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({}, 404))
      .mockResolvedValueOnce(json({ access_token: "synthetic-google-token", expires_in: 3600 }));
    await expect(getServerManagedToken()).resolves.toBeNull();
    expect(await getServerManagedToken()).toHaveProperty("token", "synthetic-google-token");
  });
  it("distinguishes unavailable service from intentionally unconfigured service", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(json({ configured: false, linked: false }));
    expect(await fetchDriveServerStatus()).toHaveProperty("error");
    expect(await fetchDriveServerStatus()).not.toHaveProperty("error");
  });
  it("does not report unlink success on unauthorized responses", async () => {
    vi.mocked(fetch).mockResolvedValue(json({}, 401));
    await expect(unlinkDriveServer()).rejects.toThrow("接続許可");
  });
  it("rejects malformed token responses", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ access_token: "synthetic-token", expires_in: -1 }));
    await expect(getServerManagedToken()).resolves.toBeNull();
  });
  it("persists a bootstrap token only for the unchanged connection", async () => {
    config.token = "";
    bootstrap.mockResolvedValue("synthetic-bootstrap");
    vi.mocked(fetch).mockResolvedValue(json({ access_token: "synthetic-google-token", expires_in: 3600 }));
    expect(await getServerManagedToken()).toHaveProperty("token", "synthetic-google-token");
    expect(config.token).toBe("synthetic-bootstrap");
  });
  it("does not install a late bootstrap result into a different connection", async () => {
    config.token = "";
    bootstrap.mockImplementation(async () => { config.serverUrl = "https://other.example"; return "synthetic-old-bootstrap"; });
    await expect(getServerManagedToken()).resolves.toBeNull();
    expect(config.token).toBe("");
    expect(fetch).not.toHaveBeenCalled();
  });
});
