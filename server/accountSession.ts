// Only the server can open these cookies. Purpose and origin bind the flow and session separately.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

import type { GoogleService } from "../shared/googleServices.js";

const SESSION = "tt_account_v1";
const FLOW = "tt_google_flow_v1";
export const FLOW_SECONDS = 600;
export const SESSION_SECONDS = 30 * 86400;

export interface AccountSession {
  subject: string;
  email: string;
  refreshToken: string | null;
  googleLinked: boolean;
}
interface Flow { state: string; verifier: string; services: boolean; service?: GoogleService; myDriveOnly?: boolean; popup: boolean; previousSubject?: string }

export function accountOrigin(host?: string): string | null {
  const configured = process.env.ACCOUNT_PUBLIC_ORIGIN ||
    (process.env.PUBLIC_HOST ? `https://${process.env.PUBLIC_HOST}` : "") ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");
  try {
    const origin = new URL(configured || `http://${host}`);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
    if ((!configured && !local) || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash ||
        !(origin.protocol === "https:" || (origin.protocol === "http:" && local))) return null;
    if (host && origin.host !== host) return null;
    return origin.origin;
  } catch { return null; }
}

export function accountConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && (process.env.ACCOUNT_SESSION_SECRET?.length ?? 0) >= 32);
}

function cipherKey() {
  const secret = process.env.ACCOUNT_SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("account_not_configured");
  return createHash("sha256").update(secret).digest();
}
function aad(name: string) {
  return Buffer.from([name, process.env.GOOGLE_CLIENT_ID, process.env.ACCOUNT_PUBLIC_ORIGIN || process.env.PUBLIC_HOST || process.env.VERCEL_PROJECT_PRODUCTION_URL].join("|"));
}
function serialize(name: string, value: string, seconds: number, origin: string) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${origin.startsWith("https:") ? "; Secure" : ""}`;
}
function seal(name: string, data: unknown, seconds: number, origin: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cipherKey(), iv);
  cipher.setAAD(aad(name));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ data, expires: Date.now() + seconds * 1000 }), "utf8"), cipher.final()]);
  const value = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
  if (value.length > 3800) throw new Error("session_too_large");
  return serialize(name, value, seconds, origin);
}
function read<T>(cookies: string | undefined, name: string): T | null {
  try {
    const raw = cookies?.split(";").map(s => s.trim()).find(s => s.startsWith(name + "="))?.slice(name.length + 1);
    if (!raw || raw.length > 3800) return null;
    const bytes = Buffer.from(raw, "base64url");
    const cipher = createDecipheriv("aes-256-gcm", cipherKey(), bytes.subarray(0, 12));
    cipher.setAAD(aad(name)); cipher.setAuthTag(bytes.subarray(12, 28));
    const record = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8"));
    return record.expires > Date.now() ? record.data : null;
  } catch { return null; }
}
export const getAccountSession = (cookies?: string) => read<AccountSession>(cookies, SESSION);
export const getAccountFlow = (cookies?: string) => read<Flow>(cookies, FLOW);
export const sessionCookie = (session: AccountSession, origin: string) => seal(SESSION, session, SESSION_SECONDS, origin);
export const flowCookie = (flow: Flow, origin: string) => seal(FLOW, flow, FLOW_SECONDS, origin);
export const expireSession = (origin: string) => serialize(SESSION, "", 0, origin);
export const expireFlow = (origin: string) => serialize(FLOW, "", 0, origin);

const serviceCookieName = (service: GoogleService) => "tt_google_" + service + "_v1";

/** Old sessions stored one verified combined grant. An explicit null overrides that legacy grant for one service. */
interface GoogleGrant { subject: string; token: string | null; driveAppData?: boolean }
export function googleGrantDetails(cookies: string | undefined, session: AccountSession, service: GoogleService): GoogleGrant | null {
  const grant = read<GoogleGrant>(cookies, serviceCookieName(service));
  if (grant?.subject === session.subject) return grant;
  return session.googleLinked ? { subject: session.subject, token: session.refreshToken } : null;
}
export function googleGrant(cookies: string | undefined, session: AccountSession, service: GoogleService): string | null {
  return googleGrantDetails(cookies, session, service)?.token ?? null;
}
export function googleGrantCookie(service: GoogleService, subject: string, token: string | null, origin: string, driveAppData?: boolean) {
  return seal(serviceCookieName(service), { subject, token, driveAppData }, SESSION_SECONDS, origin);
}
export const expireGoogleGrant = (service: GoogleService, origin: string) => serialize(serviceCookieName(service), "", 0, origin);
