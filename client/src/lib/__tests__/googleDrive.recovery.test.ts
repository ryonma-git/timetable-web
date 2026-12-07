import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { serverToken } = vi.hoisted(() => ({ serverToken: vi.fn() }));
vi.mock("../driveServerAuth", () => ({ getServerManagedToken: serverToken }));

beforeEach(() => {
  vi.resetModules();
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network request"); }));
  serverToken.mockReset().mockResolvedValue({ token: "synthetic-fresh", expiresAt: Date.now() + 3600000 });
});
afterEach(() => { vi.unstubAllGlobals(); });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const snapshot = (id: string) => ({ id, name: "timetable_data.timetable", createdTime: "2026-11-17T00:00:00Z", modifiedTime: "2026-11-17T00:00:00Z", size: "100", version: "1" });

describe("Drive recovery and truthful failures", () => {
  it("refreshes an expired token before upload and uses the refreshed bearer", async () => {
    const drive = await import("../googleDrive");
    drive.persistToken("synthetic-expired", Date.now() - 1);
    const fetcher = vi.mocked(fetch).mockResolvedValueOnce(json({ files: [] })).mockResolvedValueOnce(json({ id: "created" }))
      .mockResolvedValueOnce(json({ files: [snapshot("created")] }));
    await expect(drive.uploadToDrive("synthetic timetable")).resolves.toBe("created");
    expect(serverToken).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls.map(call => (call[1]?.headers as Record<string, string>).Authorization)).toEqual([
      "Bearer synthetic-fresh", "Bearer synthetic-fresh", "Bearer synthetic-fresh",
    ]);
  });

  it("retries an early 401 with the new token, including multipart upload", async () => {
    const drive = await import("../googleDrive");
    drive.persistToken("synthetic-old", Date.now() + 3600000);
    const fetcher = vi.mocked(fetch)
      .mockResolvedValueOnce(json({ files: [] }))
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ id: "existing" }))
      .mockResolvedValueOnce(json({ files: [snapshot("existing")] }));
    await expect(drive.uploadToDrive("synthetic timetable")).resolves.toBe("existing");
    expect(serverToken).toHaveBeenCalledTimes(1);
    expect((fetcher.mock.calls[2][1]?.headers as Record<string, string>).Authorization).toBe("Bearer synthetic-fresh");
    expect(fetcher.mock.calls[2][1]?.method).toBe("POST");
  });

  it("does not turn failed backup listing into an empty successful result", async () => {
    const drive = await import("../googleDrive");
    vi.mocked(fetch).mockResolvedValue(json({}, 503));
    await expect(drive.listBackupFiles()).rejects.toThrow("503");
  });

  it("listing an absent backup folder is read-only and returns empty", async () => {
    const drive = await import("../googleDrive");
    const fetcher = vi.mocked(fetch).mockResolvedValue(json({ files: [] }));
    await expect(drive.listBackupFiles()).resolves.toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1]?.method).toBe("GET");
  });

  it("keeps backup files from every page", async () => {
    const drive = await import("../googleDrive");
    vi.mocked(fetch).mockResolvedValueOnce(json({ files: [{ id: "folder" }] }))
      .mockResolvedValueOnce(json({ files: [{ id: "one" }], nextPageToken: "next" }))
      .mockResolvedValueOnce(json({ files: [{ id: "two" }] }));
    await expect(drive.listBackupFiles()).resolves.toEqual([{ id: "one" }, { id: "two" }]);
    expect(String(vi.mocked(fetch).mock.calls[2][0])).toContain("pageToken=next");
  });

  it("lists manual backups without reading the hidden area and includes matching folders from earlier saves", async () => {
    const drive = await import("../googleDrive");
    const manual = (id: string, date: string) => ({ id, name: id + ".timetable", modifiedTime: date });
    const older = manual("old", "2026-01-01T00:00:00Z");
    const newer = manual("new", "2026-11-01T00:00:00Z");
    const fetcher = vi.mocked(fetch).mockResolvedValueOnce(json({ files: [{ id: "first" }, { id: "second" }] }))
      .mockResolvedValueOnce(json({ files: [older, { ...newer, name: "unrelated.pdf" }] }))
      .mockResolvedValueOnce(json({ files: [newer] }));
    const result = await drive.listRestorableDriveBackups(false);
    expect(result.files.map(file => file.id)).toEqual(["new", "old"]);
    expect(result.incomplete).toBe(false);
    expect(fetcher.mock.calls.every(([url]) => new URL(String(url)).searchParams.get("spaces") === "drive")).toBe(true);
  });

  it("combines legacy and manual copies by their modification date and distinguishes partial results from an empty list", async () => {
    const drive = await import("../googleDrive");
    const fetcher = vi.mocked(fetch);
    let unavailable = false;
    fetcher.mockImplementation(async url => {
      const params = new URL(String(url)).searchParams;
      if (params.get("spaces") === "appDataFolder") return unavailable ? json({}, 503) : json({ files: [snapshot("legacy")] });
      if (params.get("q")?.includes("in parents")) return json({ files: [{ id: "old", name: "old.timetable", modifiedTime: "2026-01-01T00:00:00Z" }] });
      return json({ files: [{ id: "folder" }] });
    });
    expect((await drive.listRestorableDriveBackups(true)).files.map(file => file.id)).toEqual(["legacy", "old"]);
    unavailable = true;
    const result = await drive.listRestorableDriveBackups(true);
    expect(result.incomplete).toBe(true);
    expect(result.files.map(file => file.id)).toEqual(["old"]);
    fetcher.mockImplementation(async () => json({}, 503));
    await expect(drive.listRestorableDriveBackups(false)).rejects.toThrow("503");
    await expect(drive.listRestorableDriveBackups(true)).rejects.toThrow("503");
  });

  it("does not silently log back in after explicit disconnect, including an in-flight refresh", async () => {
    const drive = await import("../googleDrive");
    let resolve!: (value: { token: string; expiresAt: number }) => void;
    serverToken.mockImplementation(() => new Promise(r => { resolve = r; }));
    const pending = drive.ensureFreshToken();
    await vi.waitFor(() => expect(serverToken).toHaveBeenCalledTimes(1));
    drive.disconnectDrive();
    resolve({ token: "synthetic-late", expiresAt: Date.now() + 3600000 });
    await expect(pending).resolves.toBe(false);
    await expect(drive.ensureFreshToken()).resolves.toBe(false);
    expect(drive.getAccessToken()).toBeNull();
    expect(serverToken).toHaveBeenCalledTimes(1);
  });

  it("shares one refresh between concurrent operations and notifies the UI", async () => {
    const drive = await import("../googleDrive");
    const listener = vi.fn();
    drive.subscribeTokenChanges(listener);
    await expect(Promise.all([drive.ensureFreshToken(), drive.ensureFreshToken()])).resolves.toEqual([true, true]);
    expect(serverToken).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("rejects operations when reauthentication is needed without opening GIS automatically", async () => {
    const drive = await import("../googleDrive");
    serverToken.mockResolvedValue(null);
    await expect(drive.uploadToDrive("synthetic timetable")).rejects.toThrow("再接続");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reports a blocked or closed Google popup as an actionable error", async () => {
    const drive = await import("../googleDrive");
    let clientConfig: { error_callback: (error: { type: string }) => void };
    vi.stubGlobal("window", { google: { accounts: { oauth2: {
      initTokenClient: (config: typeof clientConfig) => { clientConfig = config; return { requestAccessToken: vi.fn() }; },
    } } } });
    const error = vi.fn();
    drive.initGoogleAuth(vi.fn(), error);
    clientConfig!.error_callback({ type: "popup_failed_to_open" });
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining("ポップアップ"));
    clientConfig!.error_callback({ type: "popup_closed" });
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining("閉じられました"));
  });

  it("does not switch a manually selected browser account to the server account on expiry", async () => {
    const drive = await import("../googleDrive");
    drive.persistToken("synthetic-browser-account", Date.now() - 1, "browser");
    await expect(drive.ensureFreshToken()).resolves.toBe(false);
    expect(serverToken).not.toHaveBeenCalled();
    await expect(drive.reconnectDrive()).resolves.toBe(true);
    expect(serverToken).toHaveBeenCalledTimes(1);
  });
  it("uses the Calendar credential for Calendar-only sessions and never substitutes a Drive token", async () => {
    const drive = await import("../googleDrive");
    drive.selectManagedDriveAccount(null);
    drive.selectManagedCalendarAccount("calendar-account");
    const fetcher = vi.mocked(fetch)
      .mockResolvedValueOnce(json({ access_token: "calendar-only", expires_in: 3600 }))
      .mockResolvedValueOnce(json({ items: [{ id: "primary", summary: "My calendar" }] }));
    await expect(drive.listCalendars()).resolves.toHaveLength(1);
    expect(fetcher.mock.calls[0][0]).toBe("/api/account/google-token?service=calendar");
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).get("Authorization")).toBe("Bearer calendar-only");
    expect(drive.getAccessToken()).toBeNull();
    drive.persistToken("drive-only", Date.now() + 3600000);
    drive.selectManagedCalendarAccount(null);
    await expect(drive.listCalendars()).rejects.toThrow("Googleカレンダー");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

});
