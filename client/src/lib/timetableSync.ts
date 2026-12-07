// 時間割スナップショット同期クライアント（自宅サーバ / Vercel 共通）。
//
// サーバ契約: /api/sync（server/syncApi.ts）。
//   GET  /health           認証不要
//   GET  /bootstrap-token   localhost(=Mac)のみ。トークン自動取得用
//   GET  /snapshot          x-sync-token 必須。{version, updatedAt, payload} / 204
//   PUT  /snapshot          x-sync-token 必須。{payload, updatedAt, baseVersion?} → {version} / 409
//
// 設計方針: E2Eは今回入れない（payload平文）。将来入れる時は push前に暗号化、
// pull後に復号する層をここに挟むだけにする（UI/Contextは無改修）。

import { deserializeTimetableFile, type TimetableFile } from "./timetableFile";
import { validateSnapshotPayload } from "../../../shared/syncPayload";
export { validateSnapshotPayload } from "../../../shared/syncPayload";

const K = {
  enabled: "sync.enabled",
  serverUrl: "sync.serverUrl", // 空=同一オリジン（Macでアプリとサーバが同居する場合）
  accountId: "sync.accountId",
  token: "sync.token",
  baseVersion: "sync.baseVersion", // 実際に適用・送信確認した基準版。GETだけでは進めない
  device: "sync.device",
};

export interface SyncConfig {
  enabled: boolean;
  serverUrl: string;
  token: string;
  device: string;
  accountId?: string;
}

export function getSyncConfig(): SyncConfig {
  return {
    enabled: localStorage.getItem(K.enabled) === "1",
    serverUrl: localStorage.getItem(K.serverUrl) ?? "",
    token: localStorage.getItem(K.token) ?? "",
    accountId: localStorage.getItem(K.accountId) || "",
    device: localStorage.getItem(K.device) || defaultDeviceName(),
  };
}

export function setSyncConfig(patch: Partial<SyncConfig>): void {
  if (patch.enabled !== undefined) localStorage.setItem(K.enabled, patch.enabled ? "1" : "0");
  if (patch.serverUrl !== undefined) localStorage.setItem(K.serverUrl, patch.serverUrl.trim().replace(/\/$/, ""));
  if (patch.token !== undefined) localStorage.setItem(K.token, patch.token.trim());
  if (patch.accountId !== undefined) localStorage.setItem(K.accountId, patch.accountId);
  if (patch.device !== undefined) localStorage.setItem(K.device, patch.device.trim());
  if (typeof window !== "undefined") window.dispatchEvent(new Event("timetable:sync-config"));
}

function defaultDeviceName(): string {
  const ua = navigator.userAgent;
  if (/iphone/i.test(ua)) return "iPhone";
  if (/ipad/i.test(ua)) return "iPad";
  if (/android/i.test(ua)) return "Android";
  if (/mac/i.test(ua)) return "Mac";
  if (/win/i.test(ua)) return "Windows";
  return "デバイス";
}

function base(cfg = getSyncConfig()): string {
  return cfg.serverUrl; // "" → 相対（同一オリジン）
}

function authHeaders(cfg = getSyncConfig()): Record<string, string> {
  if (cfg.accountId) return { "x-timetable-account": cfg.accountId };
  const { token } = cfg;
  return token ? { "x-sync-token": token } : {};
}

export function syncStorageKey(cfg = getSyncConfig()): string {
  if (cfg.accountId) return `sync.journal.account.v1:${cfg.accountId}`;
  return `sync.journal.v2:${cfg.serverUrl || (typeof location !== "undefined" ? location.origin : "same-origin")}`;
}
export function getBaseVersion(cfg = getSyncConfig()): number {
  return Number(localStorage.getItem(`${syncStorageKey(cfg)}:base`) || "0") || 0;
}
export function setBaseVersion(v: number, cfg = getSyncConfig()): void {
  localStorage.setItem(`${syncStorageKey(cfg)}:base`, String(v));
}

/** Bound every request. Captured config prevents URL/token changes midway through a request. */
export async function syncRequest(path: string, init: RequestInit = {}, cfg = getSyncConfig()): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const endpoint = cfg.accountId ? "/api/account" : `${base(cfg)}/api/sync`;
    const response = await fetch(endpoint + path, { ...init, credentials: "same-origin", signal: controller.signal, cache: "no-store" });
    // Keep the timeout active until the body arrives, not just until response headers arrive.
    const body = response.status === 204 ? null : await response.text();
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (error) {
    if (controller.signal.aborted) throw new SyncError("timeout", "接続がタイムアウトしました。サーバの起動・URL・Tailscaleを確認して再試行してください");
    throw new SyncError("offline", "サーバに接続できません。通信・サーバの起動・URL・Tailscaleを確認してください。別URLのアプリから接続する場合はサーバの許可Originも確認してください");
  } finally { clearTimeout(timer); }
}

async function responseError(res: Response, action: string): Promise<SyncError> {
  let code = "";
  try { code = ((await res.json()) as { error?: string }).error ?? ""; } catch { /* not a JSON API response */ }
  if (res.status === 413) return new SyncError("too_large", "時間割がサーバーの送信サイズ上限を超えています。端末のファイル保存を利用してください");
  if (res.status === 503 && code === "storage_busy") return new SyncError("server_busy", "サーバの保存処理が使用中です。しばらくして再試行してください。続く場合はサーバの保存ロックを確認してください");
  if (res.status === 503 && code === "storage_unavailable") return new SyncError("server_storage", "サーバの保存領域を読み書きできません。サーバの容量・アクセス権・保存データを確認してください。端末の変更は保持しています");
  if (res.status === 403 && code === "origin_not_allowed") return new SyncError("origin_not_allowed", "このアプリのURLがサーバの許可Originにありません。サーバと同じURLでアプリを開くか、管理者に許可Originの設定を依頼してください");
  if (res.status === 404) return new SyncError("wrong_server", "同期APIが見つかりません。サーバURLとサーバのアプリ更新を確認してください");
  if (res.status === 400) return new SyncError("invalid_request", "送信する時間割データをサーバが受け付けませんでした。端末の内容をファイル保存し、データ形式を確認してください");
  return new SyncError("server_error", `${action}に失敗しました (HTTP ${res.status})。端末の内容は保持しています`);
}

export interface SyncHealth {
  ok: boolean;
  kind?: string;
  hasSnapshot?: boolean;
  version?: number;
}

/** サーバ疎通確認（認証不要）。到達できなければ ok:false。 */
export async function syncHealth(cfg = getSyncConfig()): Promise<SyncHealth> {
  try {
    const res = await syncRequest("/health", {}, cfg);
    if (!res.ok) return { ok: false };
    const value = await res.json();
    return value?.ok === true && typeof value.version === "number" ? value as SyncHealth : { ok: false };
  } catch {
    return { ok: false };
  }
}

/**
 * localhost(=Mac)のみ: サーバからトークンを自動取得して保存する。
 * 取得した値をそのまま返す（呼び出し側で即使えるようにするため）。
 * ★以前は boolean のみ返し、呼び出し側が Reactコンテキストの config.token を
 * await後に読み直していたが、setState の反映が非同期なため直後は古い値のままで、
 * 何度もボタンを押してようやく反映されたように見える不具合があった。
 */
export async function bootstrapToken(cfg = getSyncConfig()): Promise<string | null> {
  try {
    const res = await syncRequest("/bootstrap-token", {}, cfg);
    if (!res.ok) return null;
    const { token } = (await res.json()) as { token?: string };
    if (token) {
      return token;
    }
    return null;
  } catch {
    return null;
  }
}

export interface RemoteSnapshot {
  version: number;
  updatedAt: string;
  savedAt?: string;
  device?: string;
  payload: TimetableFile;
}

/** サーバの最新を取得。未保存(204)は null。 */
export async function pullSnapshot(cfg = getSyncConfig()): Promise<RemoteSnapshot | null> {
  const res = await syncRequest("/snapshot", { headers: authHeaders(cfg) }, cfg);
  if (res.status === 204) return null;
  if (res.status === 401) throw new SyncError("unauthorized", cfg.accountId ? "同期を設定したGoogleアカウントでログインしてください" : "同期トークンが正しくありません");
  if (!res.ok) throw await responseError(res, "取得");
  const d = (await res.json()) as RemoteSnapshot;
  const valid = validateSnapshotPayload(d.payload);
  if (!Number.isSafeInteger(d.version) || d.version < 1 || !valid.ok) {
    throw new SyncError("invalid_snapshot", "サーバのデータを読み込めません。ローカルの内容は保持されています");
  }
  try { d.payload = deserializeTimetableFile(JSON.stringify(d.payload)).file; }
  catch { throw new SyncError("invalid_snapshot", "サーバのデータを読み込めません。ローカルの内容は保持されています"); }
  return d;
}

export type AccountRevision = Pick<RemoteSnapshot, "version" | "savedAt" | "updatedAt" | "device">;

async function accountHistoryRequest(accountId: string, path: string): Promise<unknown> {
  const config = { ...getSyncConfig(), accountId };
  const response = await syncRequest(path, { headers: authHeaders(config) }, config);
  if (response.status === 401) throw new Error("ログイン先が変わりました。アカウントを確認してください。");
  if (response.status === 404) throw new Error("この版は保存期間を過ぎています。控えの一覧を更新してください。");
  if (!response.ok) throw await responseError(response, "控えの取得");
  return response.json();
}

export async function listAccountRevisions(accountId: string): Promise<AccountRevision[]> {
  const rows = await accountHistoryRequest(accountId, "/versions");
  if (!Array.isArray(rows) || rows.some(row => !row || !Number.isSafeInteger(row.version) || row.version < 1 ||
      typeof row.updatedAt !== "string" || !Number.isFinite(Date.parse(row.savedAt || row.updatedAt)))) {
    throw new Error("控えの一覧を読み込めませんでした。");
  }
  return rows as AccountRevision[];
}

export async function getAccountRevisionFile(accountId: string, version: number): Promise<TimetableFile> {
  const row = await accountHistoryRequest(accountId, "/versions/" + version) as RemoteSnapshot | null;
  if (row?.version !== version || !validateSnapshotPayload(row.payload).ok) throw new Error("控えの時間割データを確認できませんでした。");
  return row.payload;
}

export type PushResult =
  | { ok: true; version: number }
  | { ok: false; conflict: true; serverVersion: number; updatedAt: string };

/** ローカルのファイルをサーバへ送信。baseVersion 不一致なら競合(409)。 */
export async function pushSnapshot(file: TimetableFile, baseVersion = getBaseVersion(), cfg = getSyncConfig()): Promise<PushResult> {
  const res = await syncRequest("/snapshot", {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders(cfg) },
    body: JSON.stringify({
      payload: file,
      updatedAt: file.meta?.updatedAt ?? new Date().toISOString(),
      baseVersion,
      device: cfg.device,
    }),
  }, cfg);
  if (res.status === 401) throw new SyncError("unauthorized", cfg.accountId ? "同期を設定したGoogleアカウントでログインしてください" : "同期トークンが正しくありません");
  if (res.status === 409) {
    const d = (await res.json()) as { serverVersion: number; updatedAt: string };
    return { ok: false, conflict: true, serverVersion: d.serverVersion, updatedAt: d.updatedAt };
  }
  if (!res.ok) throw await responseError(res, "送信");
  const d = (await res.json()) as { version: number };
  if (!Number.isSafeInteger(d.version) || d.version < 1) throw new SyncError("invalid_response", "送信の確認ができません。再試行してください");
  return { ok: true, version: d.version };
}

/** 明示的に確認した版を基準に送る。呼出し前に競合する双方のコピーを保管する。 */
export async function forcePush(file: TimetableFile, serverVersion: number): Promise<PushResult> {
  return pushSnapshot(file, serverVersion);
}

export class SyncError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * サーバから受け取った payload が取り込み可能な時間割ファイルか検証する。
 * 壊れた/古い形式を loadTimetableFile に渡すと配列の map で例外になり、
 * 「未接続」と紛らわしい表示になるため、取り込む前にここで弾く。
 */

/** 2つの updatedAt を比較。a が新しければ正。 */
export function isNewer(a?: string, b?: string): boolean {
  if (!a) return false;
  if (!b) return true;
  return new Date(a).getTime() > new Date(b).getTime();
}
