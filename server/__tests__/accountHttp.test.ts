import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountHttp } from "../accountHttp";
import { sessionCookie } from "../accountSession";

const httpFetch = globalThis.fetch;
const file = { format: "timetable-app/v1", meta: { title: "synthetic", createdAt: "2026-11-19T00:00:00Z", updatedAt: "2026-11-19T00:00:00Z" }, base: [], ops: [] };
let server: Server, origin: string, dataDir: string;
beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "timetable-account-"));
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-client"); vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-client-secret");
  vi.stubEnv("ACCOUNT_SESSION_SECRET", "test".repeat(16)); vi.stubEnv("SYNC_DATA_DIR", dataDir);
  for (const key of ["VERCEL", "PUBLIC_HOST", "ACCOUNT_PUBLIC_ORIGIN", "TIMETABLE_DATABASE_URL", "KV_REST_API_URL", "UPSTASH_REDIS_REST_URL"]) vi.stubEnv(key, "");
  server = createServer(accountHttp);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); if (!address || typeof address === "string") throw Error("No test server");
  origin = "http://127.0.0.1:" + address.port;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
  await rm(dataDir, { recursive: true });
});
const request = (route: string, options?: RequestInit) => httpFetch(origin + "/api/account/" + route, { redirect: "manual", ...options });
function accountCookie(id: string) {
  return sessionCookie({ subject: id, email: id + "@example.invalid", refreshToken: "test-refresh", googleLinked: true }, origin).split(";")[0];
}

function browserCookies() {
  const jar = new Map<string, string>();
  return {
    header: () => Array.from(jar, ([k, v]) => k + "=" + v).join("; "),
    accept(response: Response) {
      for (const set of response.headers.getSetCookie()) {
        const [key, value] = set.split(";")[0].split("=");
        if (set.includes("Max-Age=0")) jar.delete(key); else jar.set(key, value);
      }
    },
  };
}

describe("one-account-per-session Google connection and sync", () => {
  it("binds the authorization code to the initiating session and supports a separate Drive consent", async () => {
    const start = await request("start?services=1", { method: "POST", headers: { Origin: origin } });
    expect(start.status).toBe(303);
    const target = new URL(start.headers.get("location")!);
    expect(target.origin).toBe("https://accounts.google.com");
    expect(target.searchParams.get("redirect_uri")).toBe(origin + "/api/account/callback");
    expect(target.searchParams.get("code_challenge_method")).toBe("S256");
    const cookie = start.headers.getSetCookie()[0].split(";")[0];
    const google = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: "test-access", refresh_token: "test-refresh", scope: target.searchParams.get("scope") }))
      .mockResolvedValueOnce(Response.json({ sub: "account-a", email: "a@example.invalid", email_verified: true }));
    vi.stubGlobal("fetch", google);
    const callback = "callback?code=test-code&state=" + target.searchParams.get("state");
    expect((await request(callback)).headers.get("location")).toContain("failed");
    expect(google).not.toHaveBeenCalled();
    const granted = await request(callback, { headers: { cookie } });
    expect(granted.headers.get("location")).toContain("connected");
    const session = granted.headers.getSetCookie().find(s => s.startsWith("tt_account_"))!;
    expect(session).toContain("HttpOnly"); expect(session).not.toContain("test-refresh");
    const browser = browserCookies(); browser.accept(granted);
    const status = await (await request("status", { headers: { cookie: browser.header() } })).json();
    expect(status.account).toEqual({ id: "account-a", email: "a@example.invalid", googleLinked: true, driveLinked: true, driveAppDataLinked: true, calendarLinked: true });
    expect(JSON.stringify(status)).not.toContain("test-refresh");
    google.mockResolvedValueOnce(Response.json({ access_token: "short-lived", expires_in: 3600 }));
    const token = await request("google-token", { method: "POST", headers: { origin, cookie: browser.header(), "x-timetable-account": "account-a" } });
    expect(await token.json()).toEqual({ access_token: "short-lived", expires_in: 3600 });
    expect((await request("logout", { method: "POST", headers: { origin } })).headers.getSetCookie()[1]).toContain("Max-Age=0");
  });

  it("starts ordinary account sync with identity scopes alone", async () => {
    const begin = await request("start", { method: "POST", headers: { origin } });
    const target = new URL(begin.headers.get("location")!);
    expect(target.searchParams.get("scope")).toBe("openid email");
    expect(target.searchParams.has("include_granted_scopes")).toBe(false);
    expect(target.searchParams.has("access_type")).toBe(false);
    expect(target.searchParams.get("prompt")).not.toBe("consent");
    const cookie = begin.headers.getSetCookie()[0].split(";")[0];
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: "identity-only", scope: "openid email" }))
      .mockResolvedValueOnce(Response.json({ sub: "basic", email: "basic@example.invalid", email_verified: true })));
    const callback = await request("callback?code=test&state=" + target.searchParams.get("state"), { headers: { cookie } });
    expect(callback.headers.get("location")).toContain("connected");
    const session = callback.headers.getSetCookie().find(c => c.startsWith("tt_account_"))!.split(";")[0];
    expect((await (await request("status", { headers: { cookie: session } })).json()).account.googleLinked).toBe(false);
    expect((await request("google-token", { method: "POST", headers: { origin, cookie: session, "x-timetable-account": "basic" } })).status).toBe(403);

  });

  it("keeps a My Drive backup working before, during and after optional legacy consent", async () => {
    const browser = browserCookies(), google = vi.fn();
    vi.stubGlobal("fetch", google);
    const headers = () => ({ origin, cookie: browser.header(), "x-timetable-account": "teacher" });
    const scopeStatus = async () => (await (await request("status", { headers: headers() })).json()).account;
    const fileScope = "https://www.googleapis.com/auth/drive.file";
    const fullScope = fileScope + " https://www.googleapis.com/auth/drive.appdata";
    const authorize = async (query: string, granted: string, refresh = "") => {
      const begin = await request("start" + query, { method: "POST", headers: headers() });
      browser.accept(begin);
      const target = new URL(begin.headers.get("location")!);
      google.mockResolvedValueOnce(Response.json({ access_token: "access", refresh_token: refresh, scope: granted }))
        .mockResolvedValueOnce(Response.json({ sub: "teacher", email: "teacher@example.invalid", email_verified: true }));
      const callback = await request("callback?code=example&state=" + target.searchParams.get("state"), { headers: headers() });
      browser.accept(callback);
      return { scopes: target.searchParams.get("scope"), result: callback.headers.get("location") };
    };
    const first = await authorize("?service=drive&storage=my-drive", fileScope, "files-only");
    expect(first.scopes).toBe("openid email " + fileScope);
    expect(first.result).toContain("connected");
    expect(await scopeStatus()).toMatchObject({ driveLinked: true, driveAppDataLinked: false, calendarLinked: false });
    await authorize("", "openid email");
    expect((await scopeStatus()).driveAppDataLinked).toBe(false);
    expect((await authorize("?service=drive", "openid email")).result).toContain("cancelled");
    expect((await scopeStatus()).driveLinked).toBe(true);
    const refresh = async (scope: string) => {
      google.mockResolvedValueOnce(Response.json({ access_token: "short", scope, expires_in: 3600, refresh_token: "rotated" }));
      const response = await request("google-token?service=drive", { method: "POST", headers: headers() });
      browser.accept(response);
      expect(response.status).toBe(200);
    };
    await refresh(fileScope);
    expect((await scopeStatus()).driveAppDataLinked).toBe(false);
    expect((await authorize("?service=drive", fullScope, "full")).result).toContain("connected");
    expect((await scopeStatus()).driveAppDataLinked).toBe(true);
    await refresh(fileScope);
    expect(await scopeStatus()).toMatchObject({ driveLinked: true, driveAppDataLinked: false });
  });

  it("grants, refreshes and disconnects services independently, including an older Calendar grant", async () => {
    const browser = browserCookies(), google = vi.fn();
    vi.stubGlobal("fetch", google);
    const headers = () => ({ origin, cookie: browser.header(), "x-timetable-account": "teacher" });
    const status = async () => (await (await request("status", { headers: headers() })).json()).account;
    const consent = async (service: "drive" | "calendar", token: string, options: { scope?: string; subject?: string } = {}) => {
      const begin = await request("start?service=" + service, { method: "POST", headers: headers() });
      const target = new URL(begin.headers.get("location")!); browser.accept(begin);
      const requested = target.searchParams.get("scope")!;
      expect(requested).not.toContain(service === "drive" ? "/auth/calendar" : "/auth/drive");
      expect(target.searchParams.has("include_granted_scopes")).toBe(false);
      if (service === "calendar") {
        expect(requested).toContain("/auth/calendar.calendarlist.readonly");
        expect(requested).not.toContain("/auth/calendar.readonly");
      }
      google.mockResolvedValueOnce(Response.json({ access_token: "access", refresh_token: token, scope: options.scope ?? requested }))
        .mockResolvedValueOnce(Response.json({ sub: options.subject ?? "teacher", email: "teacher@example.invalid", email_verified: true }));
      const result = await request("callback?code=sample&state=" + target.searchParams.get("state"), { headers: headers() });
      browser.accept(result);
      return result.headers.get("location");
    };
    expect(await consent("drive", "drive-refresh")).toContain("connected");
    expect(await status()).toMatchObject({ driveLinked: true, calendarLinked: false });
    expect((await request("google-token?service=calendar", { method: "POST", headers: headers() })).status).toBe(403);
    expect(await consent("calendar", "partial", { scope: "https://www.googleapis.com/auth/calendar.events" })).toContain("cancelled");
    expect(await status()).toMatchObject({ driveLinked: true, calendarLinked: false });
    expect(await consent("calendar", "different-user", { subject: "someone-else" })).toContain("failed");
    expect(await status()).toMatchObject({ id: "teacher", driveLinked: true, calendarLinked: false });
    expect(await consent("calendar", "calendar-refresh", {
      scope: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly",
    })).toContain("connected");
    expect(await status()).toMatchObject({ driveLinked: true, calendarLinked: true });
    for (const service of ["calendar", "drive"]) {
      google.mockResolvedValueOnce(Response.json({ access_token: "short", expires_in: 3600 }));
      expect((await request("google-token?service=" + service, { method: "POST", headers: headers() })).status).toBe(200);
      expect(google.mock.lastCall![1].body.get("refresh_token")).toBe(service + "-refresh");
    }
    const remove = await request("disconnect-service?service=drive", { method: "POST", headers: headers() });
    browser.accept(remove); expect(await status()).toMatchObject({ driveLinked: false, calendarLinked: true });
    google.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
    const revoked = await request("google-token?service=calendar", { method: "POST", headers: headers() });
    expect(revoked.status).toBe(403); browser.accept(revoked);
    expect(await status()).toMatchObject({ id: "teacher", driveLinked: false, calendarLinked: false });
    expect((await request("snapshot", { headers: headers() })).status).toBe(204);
  });

  it("preserves a different service on legacy sessions and signs a new identity in without the old grants", async () => {
    const browser = browserCookies(), google = vi.fn(); vi.stubGlobal("fetch", google);
    browser.accept(new Response(null, { headers: { "Set-Cookie": accountCookie("a") } }));
    const headers = () => ({ origin, cookie: browser.header(), "x-timetable-account": "a" });
    const unlink = await request("disconnect-service?service=drive", { method: "POST", headers: headers() });
    browser.accept(unlink);
    expect((await (await request("status", { headers: headers() })).json()).account).toMatchObject({ driveLinked: false, calendarLinked: true });
    const begin = await request("start", { method: "POST", headers: headers() });
    browser.accept(begin); const state = new URL(begin.headers.get("location")!).searchParams.get("state");
    google.mockResolvedValueOnce(Response.json({ access_token: "identity" }))
      .mockResolvedValueOnce(Response.json({ sub: "b", email: "b@example.invalid", email_verified: true }));
    browser.accept(await request("callback?state=" + state + "&code=id", { headers: headers() }));
    expect((await (await request("status", { headers: headers() })).json()).account).toMatchObject({ id: "b", driveLinked: false, calendarLinked: false });
    expect((await request("google-token?service=calendar", { method: "POST", headers: { ...headers(), "x-timetable-account": "b" } })).status).toBe(403);
  });

  it("shares a user's snapshots across devices, preserving conflicts and isolating a second account", async () => {
    const a = { cookie: accountCookie("a"), "x-timetable-account": "a", origin, "Content-Type": "application/json" };
    const deviceB = { ...a, cookie: accountCookie("a") }, other = { ...a, cookie: accountCookie("b"), "x-timetable-account": "b" };
    const body = JSON.stringify({ payload: file, baseVersion: 0, updatedAt: file.meta.updatedAt });
    expect((await request("snapshot")).status).toBe(401);
    expect((await request("snapshot", { method: "PUT", body, headers: { ...a, origin: "https://elsewhere.invalid" } })).status).toBe(403);
    expect((await request("snapshot", { method: "PUT", body, headers: a })).status).toBe(200);
    expect((await request("snapshot", { method: "PUT", body, headers: deviceB })).status).toBe(409);
    expect((await (await request("snapshot", { headers: deviceB })).json()).payload.meta.title).toBe("synthetic");
    expect((await request("snapshot", { headers: other })).status).toBe(204);
    expect((await request("snapshot", { method: "PUT", body, headers: { ...a, cookie: other.cookie } })).status).toBe(401);
  });
  it("downloads a previous version without changing the current snapshot and scopes history to the session", async () => {
    const headers = (id: string) => ({ cookie: accountCookie(id), "x-timetable-account": id, origin, "Content-Type": "application/json" });
    const save = (id: string, baseVersion: number, title: string) => request("snapshot", { method: "PUT", headers: headers(id),
      body: JSON.stringify({ payload: { ...file, meta: { ...file.meta, title } }, baseVersion, updatedAt: file.meta.updatedAt }) });
    expect((await save("a", 0, "Original A")).status).toBe(200);
    expect((await save("a", 1, "Updated A")).status).toBe(200);
    expect((await save("b", 0, "Only B")).status).toBe(200);
    const list = await (await request("versions", { headers: headers("a") })).json();
    expect(list.map((row: { version: number }) => row.version)).toEqual([2, 1]);
    expect(list[0]).not.toHaveProperty("payload");
    expect((await (await request("versions/1", { headers: headers("a") })).json()).payload.meta.title).toBe("Original A");
    expect((await (await request("snapshot", { headers: headers("a") })).json()).payload.meta.title).toBe("Updated A");
    expect((await request("versions/1")).status).toBe(401);
    expect((await request("versions", { headers: { ...headers("b"), "x-timetable-account": "a" } })).status).toBe(401);
    expect((await request("versions/1", { headers: { ...headers("b"), "x-timetable-account": "a" } })).status).toBe(401);
    expect((await (await request("versions/1", { headers: headers("b") })).json()).payload.meta.title).toBe("Only B");
    expect((await request("versions/2", { headers: headers("b") })).status).toBe(404);
  });

});
