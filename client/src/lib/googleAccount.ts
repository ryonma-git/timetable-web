import type { GoogleService } from "@shared/googleServices";

export interface GoogleAccount { id: string; email: string; googleLinked: boolean; driveLinked: boolean; calendarLinked: boolean; driveAppDataLinked?: boolean }
export interface AccountStatus { configured: boolean; syncAvailable: boolean; account: GoogleAccount | null }

export const ACCOUNT_SITE = "https://ryonma-timetable.vercel.app";

export function usesAccountSync(status: AccountStatus | null): boolean {
  // The public site still uses account sync while offline or awaiting its first status response.
  return status?.configured === true || (typeof location !== "undefined" && location.origin === ACCOUNT_SITE);
}

export async function fetchAccountStatus(): Promise<AccountStatus | null> {
  try {
    const res = await fetch("/api/account/status", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(6000) });
    if (res.status === 404 || (res.ok && res.headers.get("content-type")?.includes("text/html"))) return { configured: false, syncAvailable: false, account: null };
    if (!res.ok) return null;
    const value = await res.json() as AccountStatus;
    if (value.account) {
      // Allow a cached frontend to reconnect across a rolling upgrade of the backend.
      value.account.driveLinked ??= value.account.googleLinked;
      value.account.calendarLinked ??= value.account.googleLinked;
    }
    return typeof value.configured === "boolean" && typeof value.syncAvailable === "boolean" ? value : null;
  } catch { return null; }
}
export function inTimetableWebView(): boolean {
  return typeof window !== "undefined" && Boolean((window as Window & { webkit?: { messageHandlers?: { timetableAppleAI?: unknown } } }).webkit?.messageHandlers?.timetableAppleAI);
}
const LOGIN_RETURN_KEY = "timetable.account.return-dialog";
export function takeAccountReturnDialog(): "dialog:sync" | "dialog:driveBackup" | null {
  try {
    const dialog = sessionStorage.getItem(LOGIN_RETURN_KEY);
    sessionStorage.removeItem(LOGIN_RETURN_KEY);
    return dialog === "dialog:sync" || dialog === "dialog:driveBackup" ? dialog : null;
  } catch { return null; }
}
export function startGoogleAccountLogin(service?: GoogleService, storage?: "my-drive") {
  const form = document.createElement("form");
  form.method = "POST";
  const tabName = "timetable-account-" + Date.now();
  const tab = window.open("", tabName, "popup,width=540,height=680");
  try {
    if (!tab && service !== "calendar") sessionStorage.setItem(LOGIN_RETURN_KEY, service === "drive" ? "dialog:driveBackup" : "dialog:sync");
    else sessionStorage.removeItem(LOGIN_RETURN_KEY);
  } catch { /* Login also works when storage is unavailable. */ }
  const query = new URLSearchParams();
  if (service) query.set("service", service);
  if (service === "drive" && storage) query.set("storage", storage);
  if (tab) { form.target = tabName; query.set("popup", "1"); }
  form.action = "/api/account/start?" + query;
  document.body.appendChild(form); form.submit(); form.remove();
}
export async function logoutGoogleAccount() {
  const response = await fetch("/api/account/logout", { method: "POST", credentials: "same-origin", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("ログアウトできませんでした。ネットワークを確認して、もう一度お試しください。");
}
export function notifyGoogleServicesChanged() {
  window.dispatchEvent(new Event("timetable:google-services"));
  localStorage.setItem("timetable.account.event", JSON.stringify({ result: "permissions", id: Date.now() }));
}
export async function disconnectGoogleService(accountId: string, service: GoogleService) {
  const response = await fetch("/api/account/disconnect-service?service=" + service, {
    method: "POST", headers: { "x-timetable-account": accountId }, credentials: "same-origin", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error("接続の解除を確認できませんでした。ネットワークとログイン先を確認してください。");
  notifyGoogleServicesChanged();
}
export async function getAccountServiceToken(accountId: string, service: GoogleService) {
  const response = await fetch("/api/account/google-token?service=" + service, {
    method: "POST", headers: { "x-timetable-account": accountId }, credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) notifyGoogleServicesChanged();
    return null;
  }
  const data = await response.json() as { access_token?: string; expires_in?: number; driveScopeChanged?: boolean };
  if (data.driveScopeChanged) notifyGoogleServicesChanged();
  if (typeof data.access_token !== "string" || !Number.isFinite(data.expires_in) || data.expires_in! <= 0) return null;
  return { token: data.access_token, expiresAt: Date.now() + Math.max(1, data.expires_in! - Math.min(300, data.expires_in! / 10)) * 1000 };
}
