import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let directory: string;
beforeEach(async () => {
  vi.resetModules();
  directory = await mkdtemp(path.join(tmpdir(), "timetable-drive-test-"));
  vi.stubEnv("SYNC_DATA_DIR", directory);
  vi.stubEnv("SYNC_TOKEN", "synthetic-env-token");
  vi.stubEnv("GOOGLE_CLIENT_ID", "synthetic-client");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "synthetic-secret");
  vi.stubEnv("PUBLIC_HOST", "synthetic.example");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network request"); }));
});
afterEach(async () => {
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});
const req = (pathname: string, token = "synthetic-env-token") => ({
  method: "GET", pathname, token, query: new URLSearchParams(), origin: "http://localhost:3000",
});

describe("Drive server authentication", () => {
  it("uses the same environment token as synchronization, even if token.txt differs", async () => {
    await writeFile(path.join(directory, "token.txt"), "synthetic-old-file-token");
    const { handleDriveApi } = await import("../../../../server/driveApi");
    expect((await handleDriveApi(req("/auth-url"))).status).toBe(200);
    expect((await handleDriveApi(req("/auth-url", "synthetic-old-file-token"))).status).toBe(401);
    expect((await handleDriveApi(req("/status", ""))).status).toBe(401);
    expect((await handleDriveApi(req("/status"))).status).toBe(200);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("keeps OAuth failures inside a safe API response and never returns provider response bodies", async () => {
    const auth = await import("../../../../server/driveAuth");
    const redirect = "https://synthetic.example/api/drive/callback";
    const { state } = auth.buildAuthUrl(redirect);
    vi.mocked(fetch).mockResolvedValue(new Response("synthetic-private-provider-detail", { status: 400 }));
    const result = await auth.handleCallback("synthetic-code", state, redirect);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("synthetic-private-provider-detail");
    expect(await auth.handleCallback("synthetic-code", state, redirect)).toMatchObject({ ok: false });
  });
  it("writes new credentials privately and invalidates a previous account's cached access token", async () => {
    const auth = await import("../../../../server/driveAuth");
    await writeFile(path.join(directory, "drive-refresh-token.json"), JSON.stringify({ refresh_token: "synthetic-old-refresh", savedAt: "2026-01-01" }));
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ access_token: "synthetic-old-access", expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ refresh_token: "synthetic-new-refresh" }))
      .mockResolvedValueOnce(Response.json({ access_token: "synthetic-new-access", expires_in: 3600 }));
    expect(await auth.getServerAccessToken()).toMatchObject({ access_token: "synthetic-old-access" });
    const redirect = "https://synthetic.example/api/drive/callback";
    const { state } = auth.buildAuthUrl(redirect);
    expect(await auth.handleCallback("synthetic-code", state, redirect)).toEqual({ ok: true });
    expect(await auth.getServerAccessToken()).toMatchObject({ access_token: "synthetic-new-access" });
    const file = path.join(directory, "drive-refresh-token.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, "utf8")).refresh_token).toBe("synthetic-new-refresh");
  });
  it("rejects a changed callback address without contacting Google", async () => {
    const auth = await import("../../../../server/driveAuth");
    const { state } = auth.buildAuthUrl("https://synthetic.example/api/drive/callback");
    expect(await auth.handleCallback("synthetic-code", state, "https://other.example/api/drive/callback")).toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("reports provider connection failure without an unhandled rejection", async () => {
    const auth = await import("../../../../server/driveAuth");
    await writeFile(path.join(directory, "drive-refresh-token.json"), JSON.stringify({ refresh_token: "synthetic-refresh", savedAt: "2026-01-01" }));
    vi.mocked(fetch).mockRejectedValue(new TypeError("Synthetic offline"));
    expect(await auth.getServerAccessToken()).toEqual({ ok: false, error: "google_unreachable" });
  });
});
