// Driveのサーバー認証は時間割同期と同じ接続先・端末認証を使う。
import { bootstrapToken, getSyncConfig, setSyncConfig, type SyncConfig } from "./timetableSync";

function authHeaders(config = getSyncConfig()): Record<string, string> {
  const { token } = config;
  return token ? { "x-sync-token": token } : {};
}

async function request(path: string, init: RequestInit = {}, config = getSyncConfig()): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`${config.serverUrl}/api/drive/${path}`, {
      ...init, cache: "no-store", signal: controller.signal,
    });
    if (getSyncConfig().serverUrl !== config.serverUrl) throw new Error("接続先が変更されました。新しい接続先で再試行してください。");
    return response;
  } finally {
    clearTimeout(timeout);
  }
}

async function ensureAuthToken(): Promise<SyncConfig> {
  const config = getSyncConfig();
  if (config.token) return config;
  const token = await bootstrapToken(config); // サーバーが許可するローカル接続でのみ取得できる
  const current = getSyncConfig();
  if (current.serverUrl !== config.serverUrl || current.token !== config.token) {
    throw new Error("接続設定が変更されました。新しい設定で再試行してください。");
  }
  if (token) setSyncConfig({ token });
  return { ...config, token: token ?? "" };
}

export interface DriveServerStatus {
  configured: boolean;
  linked: boolean;
  linkedAt?: string | null;
  /** 未設定と通信失敗を区別する。linkedは認証情報の存在であり有効性の保証ではない。 */
  error?: string;
}

export async function fetchDriveServerStatus(): Promise<DriveServerStatus> {
  try {
    const config = await ensureAuthToken();
    const res = await request("status", { headers: authHeaders(config) }, config);
    if (res.status === 404) return { configured: false, linked: false };
    if (res.status === 401) throw new Error("サーバーには届きました。Google連携の確認には端末共有の接続許可が必要です。");
    if (!res.ok) throw new Error(`Google連携の状態を確認できません (HTTP ${res.status})`);
    const status = await res.json() as DriveServerStatus;
    if (typeof status.configured !== "boolean" || typeof status.linked !== "boolean") {
      throw new Error("接続先からGoogle連携の状態を確認できませんでした。接続先を確認してください。");
    }
    return status;
  } catch (error) {
    return {
      configured: false, linked: false,
      error: error instanceof Error && error.name !== "AbortError" && error.name !== "TypeError"
        ? error.message : "Google連携サーバーに届きません。端末共有の接続先とネットワークを確認し、再試行してください。",
    };
  }
}

/** タブはSafari対策としてクリックハンドラから同期的に開いて渡す。 */
export async function startDriveServerLink(tab: Window | null): Promise<{ ok: boolean; error?: string }> {
  try {
    const config = await ensureAuthToken();
    const res = await request("auth-url", { headers: authHeaders(config) }, config);
    if (!res.ok) {
      throw new Error(res.status === 401
        ? "サーバーには届きました。端末共有の接続許可を確認してください。"
        : `Google連携を開始できません (HTTP ${res.status})。サーバー設定を確認してください。`);
    }
    const { url } = await res.json() as { url: string };
    const target = new URL(url);
    if (target.protocol !== "https:" || target.hostname !== "accounts.google.com") {
      throw new Error("Googleの認証先を確認できませんでした。");
    }
    if (tab && !tab.closed) tab.location.href = target.href;
    else window.location.href = target.href;
    return { ok: true };
  } catch (error) {
    tab?.close();
    return { ok: false, error: error instanceof Error ? error.message : "Google連携を開始できませんでした。" };
  }
}

/** 過去の未連携キャッシュで再接続を抑止せず、毎回現在の接続先を確認する。 */
export async function getServerManagedToken(): Promise<{ token: string; expiresAt: number } | null> {
  try {
    const config = await ensureAuthToken();
    if (!config.token) return null;
    const res = await request("token", { headers: authHeaders(config) }, config);
    if (!res.ok) return null;
    const { access_token, expires_in } = await res.json() as { access_token?: unknown; expires_in?: unknown };
    if (getSyncConfig().token !== config.token || getSyncConfig().serverUrl !== config.serverUrl) return null;
    if (typeof access_token !== "string" || !access_token || typeof expires_in !== "number" || !Number.isFinite(expires_in) || expires_in <= 0) return null;
    const validSeconds = Math.max(expires_in - Math.min(300, expires_in / 10), 1);
    return { token: access_token, expiresAt: Date.now() + validSeconds * 1000 };
  } catch {
    return null; // 呼び出し元で明示的な再接続へ案内する
  }
}

export async function unlinkDriveServer(): Promise<void> {
  const res = await request("unlink", { method: "POST", headers: authHeaders() });
  if (!res.ok) {
    throw new Error(res.status === 401
      ? "解除できませんでした。端末共有の接続許可を確認してください。"
      : `Google連携を解除できませんでした (HTTP ${res.status})。再試行してください。`);
  }
}
