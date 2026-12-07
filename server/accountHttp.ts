import { randomBytes, createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { accountConfigured, accountOrigin, expireFlow, expireSession, flowCookie, getAccountFlow, getAccountSession, sessionCookie, googleGrant, googleGrantDetails, googleGrantCookie, expireGoogleGrant } from "./accountSession.js";
import { accountStoreReady, getAccountSyncStore } from "./syncStore.js";
import { handleSnapshot } from "./syncApi.js";

import { googleServiceScopes, hasGoogleServiceScopes, myDriveScope, type GoogleService } from "../shared/googleServices.js";

type Request = IncomingMessage & { originalUrl?: string; body?: unknown };
const both: GoogleService[] = ["drive", "calendar"];
function serviceParam(url: URL): GoogleService | null {
  const param = url.searchParams.get("service");
  return param === "drive" || param === "calendar" ? param : null;
}
function json(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(status === 204 ? undefined : JSON.stringify(data));
}
function finishLogin(res: ServerResponse, result: "connected" | "cancelled" | "failed", popup = false) {
  if (popup) {
    const nonce = randomBytes(16).toString("base64");
    const text = result === "connected" ? "Googleアカウントに接続しました。" : result === "cancelled" ? "Google連携を完了しませんでした。" : "Googleアカウントに接続できませんでした。";
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`);
    res.end(`<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Google連携</title>
      <p>${text} このタブを閉じて時間割に戻ってください。</p><a href="/">時間割を開く</a>
      <script nonce="${nonce}">try{localStorage.setItem("timetable.account.event",JSON.stringify({result:"${result}",id:crypto.randomUUID()}))}catch{}window.close()</script></html>`);
    return;
  }
  res.statusCode = 303;
  res.setHeader("Location", "/?google_account=" + result);
  res.end();
}
async function requestBody(req: Request) {
  if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += Buffer.byteLength(chunk);
    if (length > 8 * 1024 * 1024) throw new Error("too_large");
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}
async function googleTokens(fields: Record<string, string>) {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", body: new URLSearchParams({ ...fields, client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET! }),
    signal: AbortSignal.timeout(12000),
  });
  return { ok: response.ok, data: await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string } };
}

export async function accountHttp(req: Request, res: ServerResponse): Promise<void> {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const url = new URL(req.originalUrl || req.url || "/", "http://localhost");
  const route = url.pathname.replace(/^\/api\/account(?=\/|$)/, "");
  const origin = accountOrigin(req.headers.host);
  const configured = Boolean(origin && accountConfigured());
  const session = configured ? getAccountSession(req.headers.cookie) : null;
  if (route === "/status" && req.method === "GET") {
    const drive = session && googleGrantDetails(req.headers.cookie, session, "drive");
    const calendar = session && googleGrant(req.headers.cookie, session, "calendar");
    return json(res, 200, { configured, syncAvailable: configured && accountStoreReady(),
      account: session ? { id: session.subject, email: session.email, driveLinked: !!drive?.token, calendarLinked: !!calendar,
        driveAppDataLinked: Boolean(drive?.token && drive.driveAppData !== false),
        googleLinked: Boolean(drive?.token && drive.driveAppData !== false && drive.token === calendar) } : null });
  }
  if (!configured || !origin) return json(res, 503, { error: "account_not_configured" });
  // Cookie-bearing POST/PUT requests must originate from the registered site.
  if (req.method !== "GET" && req.headers.origin !== origin) return json(res, 403, { error: "origin_not_allowed" });
  try {
    if (route === "/start" && req.method === "POST") {
      const state = randomBytes(32).toString("base64url"), verifier = randomBytes(48).toString("base64url");
      const service = serviceParam(url);
      if (url.searchParams.has("service") && !service) return json(res, 400, { error: "invalid_service" });
      const requested: GoogleService[] = service ? [service] : url.searchParams.get("services") === "1" ? both : [];
      const myDriveOnly = service === "drive" && url.searchParams.get("storage") === "my-drive";
      const services = requested.length > 0;
      const target = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      target.search = new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID!, redirect_uri: origin + "/api/account/callback", response_type: "code",
        scope: ["openid", "email", ...(myDriveOnly ? [myDriveScope] : requested.flatMap(s => googleServiceScopes[s]))].join(" "),
        ...(services ? { access_type: "offline", prompt: "consent" } : { prompt: "select_account" }),
        state, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
        ...(session && services ? { login_hint: session.email } : {}),
      }).toString();
      res.setHeader("Set-Cookie", flowCookie({ state, verifier, services, service: service ?? undefined, myDriveOnly, popup: url.searchParams.get("popup") === "1", previousSubject: services ? session?.subject : undefined }, origin));
      res.writeHead(303, { Location: target.href }); res.end(); return;
    }
    if (route === "/callback" && req.method === "GET") {
      const flow = getAccountFlow(req.headers.cookie);
      if (!flow || flow.state !== url.searchParams.get("state")) return finishLogin(res, "failed");
      res.setHeader("Set-Cookie", expireFlow(origin));
      if (url.searchParams.get("error")) return finishLogin(res, "cancelled", flow.popup);
      const code = url.searchParams.get("code");
      if (!code) return finishLogin(res, "failed", flow.popup);
      const { ok, data } = await googleTokens({ code, code_verifier: flow.verifier, grant_type: "authorization_code", redirect_uri: origin + "/api/account/callback" });
      if (!ok || !data.access_token) return finishLogin(res, "failed", flow.popup);
      // The token was obtained directly at Google's fixed endpoint for this client's PKCE authorization code.
      const profile = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: "Bearer " + data.access_token }, signal: AbortSignal.timeout(12000),
      });
      if (!profile.ok) return finishLogin(res, "failed", flow.popup);
      const user = await profile.json() as { sub?: string; email_verified?: boolean; email?: string };
      if (typeof user.sub !== "string" || !user.sub || user.email_verified !== true || typeof user.email !== "string" || !user.email ||
          (flow.previousSubject && user.sub !== flow.previousSubject)) return finishLogin(res, "failed", flow.popup);
      const prior = session?.subject === user.sub ? session : null;
      if (flow.services && ((flow.previousSubject && prior?.subject !== flow.previousSubject) || (session && !prior))) return finishLogin(res, "failed", flow.popup);
      const requested: GoogleService[] = flow.service ? [flow.service] : flow.services ? both : [];
      const changes = [expireFlow(origin)];
      if (!prior) changes.push(...both.filter(s => !requested.includes(s)).map(s => expireGoogleGrant(s, origin)));
      let complete = true;
      // Renew a legacy combined session as separate per-service grants. A disconnected grant stays disconnected.
      if (prior && !flow.services) {
        for (const service of both) {
          const grant = googleGrantDetails(req.headers.cookie, prior, service);
          changes.push(grant?.token ? googleGrantCookie(service, user.sub, grant.token, origin, grant.driveAppData) : expireGoogleGrant(service, origin));
        }
      }
      for (const service of requested) {
        const scope = data.scope || "";
        const previous = prior && googleGrantDetails(req.headers.cookie, prior, service);
        const token = hasGoogleServiceScopes(scope, service, true) ? data.refresh_token || previous?.token : null;
        if (!token) {
          complete = false;
          if (!prior) changes.push(expireGoogleGrant(service, origin));
          continue; // Declining extra permissions must not remove an existing backup connection.
        }
        const fullDrive = service === "drive"
          ? hasGoogleServiceScopes(scope, "drive") && Boolean(data.refresh_token || previous?.driveAppData !== false)
          : undefined;
        if (service === "drive" && !flow.myDriveOnly && !fullDrive) complete = false;
        changes.push(googleGrantCookie(service, user.sub, token, origin, fullDrive));
      }
      // Adding a service to an existing account never restores an identity cookie removed by a concurrent logout.
      if (!prior || !flow.services) changes.push(sessionCookie({ subject: user.sub, email: user.email, refreshToken: null, googleLinked: false }, origin));
      res.setHeader("Set-Cookie", changes);
      return finishLogin(res, complete ? "connected" : "cancelled", flow.popup);
    }
    if (route === "/logout" && req.method === "POST") {
      res.setHeader("Set-Cookie", [...both.map(service => expireGoogleGrant(service, origin)), expireFlow(origin), expireSession(origin)]);
      return json(res, 200, { ok: true });
    }
    // Pin requests created before an account switch to their original subject.
    if (!session || req.headers["x-timetable-account"] !== session.subject) return json(res, 401, { error: "account_changed" });
    if ((route === "/google-token" || route === "/disconnect-service") && req.method === "POST") {
      const service = serviceParam(url);
      if (url.searchParams.has("service") && !service) return json(res, 400, { error: "invalid_service" });
      if (route === "/disconnect-service") {
        if (!service) return json(res, 400, { error: "service_required" });
        res.setHeader("Set-Cookie", googleGrantCookie(service, session.subject, null, origin));
        return json(res, 200, { ok: true });
      }
      const requested: GoogleService[] = service ? [service] : both;
      const token = googleGrant(req.headers.cookie, session, requested[0]);
      if (!token || !requested.every(s => googleGrant(req.headers.cookie, session, s) === token)) return json(res, 403, { error: "google_consent_required" });
      const { ok, data } = await googleTokens({ refresh_token: token, grant_type: "refresh_token" });
      // Invalidate a shared legacy grant for both services only if Google actually revoked the token.
      if (data.error === "invalid_grant") {
        res.setHeader("Set-Cookie", both.filter(s => googleGrant(req.headers.cookie, session, s) === token).map(s => googleGrantCookie(s, session.subject, null, origin)));
        return json(res, 403, { error: "google_consent_required" });
      }
      if (!ok || !data.access_token || !data.expires_in) return json(res, 502, { error: "google_unavailable" });
      const changes: string[] = [];
      const missing: GoogleService[] = [];
      let driveScopeChanged = false;
      for (const name of both) {
        const grant = googleGrantDetails(req.headers.cookie, session, name);
        if (grant?.token !== token) continue;
        const granted = typeof data.scope !== "string" || hasGoogleServiceScopes(data.scope, name, true);
        const fullDrive = name === "drive" && typeof data.scope === "string" ? hasGoogleServiceScopes(data.scope, "drive") : grant.driveAppData;
        if (!granted || (name === "drive" && !service && fullDrive === false)) missing.push(name);
        if (name === "drive" && granted && fullDrive !== undefined && fullDrive !== (grant.driveAppData !== false)) driveScopeChanged = true;
        if (!granted || data.refresh_token || (name === "drive" && driveScopeChanged)) {
          changes.push(googleGrantCookie(name, session.subject, granted ? data.refresh_token || token : null, origin, fullDrive));
        }
      }
      if (changes.length) res.setHeader("Set-Cookie", changes);
      if (requested.some(s => missing.includes(s))) return json(res, 403, { error: "google_consent_required" });
      return json(res, 200, { access_token: data.access_token, expires_in: data.expires_in, ...(driveScopeChanged && { driveScopeChanged }) });
    }
    const versionRoute = /^\/versions\/([1-9]\d{0,9})$/.exec(route);
    if (req.method === "GET" && (route === "/versions" || versionRoute)) {
      if (!accountStoreReady()) return json(res, 503, { error: "storage_unavailable" });
      const store = getAccountSyncStore(session.subject);
      if (!versionRoute) return json(res, 200, await store.listVersions());
      const version = Number(versionRoute[1]);
      const snapshot = version <= 2147483647 ? await store.getVersion(version) : null;
      return snapshot ? json(res, 200, snapshot) : json(res, 404, { error: "version_not_found" });
    }
    if (route === "/snapshot" && ["GET", "PUT"].includes(req.method || "")) {
      if (!accountStoreReady()) return json(res, 503, { error: "storage_unavailable" });
      const result = await handleSnapshot({ method: req.method!, pathname: route, body: () => requestBody(req) }, getAccountSyncStore(session.subject));
      return json(res, result.status, result.json);
    }
    return json(res, 404, { error: "not_found" });
  } catch (error) {
    if (route === "/callback") return finishLogin(res, "failed");
    if (error instanceof SyntaxError) return json(res, 400, { error: "invalid_request" });
    if (error instanceof Error && error.message === "too_large") return json(res, 413, { error: "snapshot_too_large" });
    return json(res, 503, { error: route === "/snapshot" || route.startsWith("/versions") ? "storage_unavailable" : "google_unavailable" });
  }
}
