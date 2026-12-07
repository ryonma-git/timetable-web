// Google Drive API utility for timetable file sync
// Uses Google Identity Services (GIS) token client (implicit flow)
//
// 設計方針（フールプルーフ2段階）:
//   【自動同期】 appDataFolder スコープ → 隠しフォルダに自動保存（ユーザーが誤って削除しにくい）
//   【手動バックアップ】 drive.file スコープ → マイドライブ/時間割管理/ に日付付きファイルを保存
//   【カレンダー出力】 calendar.events スコープ → Googleカレンダーにイベントを追加
//
// スコープは全て同時にリクエストし、1回のログインで全機能が使える。

import { googleServiceScopes } from "@shared/googleServices";
import { getAccountServiceToken } from "./googleAccount";
import { isTimetableFileName } from "./timetableFile";

export const GOOGLE_CLIENT_ID =
  "693809505459-k6n5u58rkccfelk5vi8nl0ee1k34435c.apps.googleusercontent.com";

// All scopes requested at once (one login covers all features)
const SCOPES = [...googleServiceScopes.drive, ...googleServiceScopes.calendar].join(" ");

// Auto-sync: hidden appDataFolder
const DRIVE_FILENAME = "timetable_data.timetable";

// Backup: visible folder in My Drive
const BACKUP_FOLDER_NAME = "時間割管理";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface GoogleUser {
  name: string;
  email: string;
  picture: string;
}

// GIS token client type (minimal)
interface TokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string; login_hint?: string }) => void;
}

// GIS global type (avoid conflict with TypeScript's built-in google namespace)
interface GISAccounts {
  oauth2: {
    initTokenClient: (config: {
      client_id: string;
      scope: string;
      callback: (response: { access_token?: string; expires_in?: number | string; error?: string }) => void;
      error_callback?: (error: { type: string }) => void;
    }) => TokenClient;
  };
  id: {
    initialize: (config: {
      client_id: string;
      callback: (response: { credential: string }) => void;
      auto_select?: boolean;
      cancel_on_tap_outside?: boolean;
    }) => void;
    renderButton: (element: HTMLElement, config: object) => void;
    prompt: () => void;
  };
}

declare global {
  interface Window {
    googleGIS?: { accounts: GISAccounts };
  }
}

// Helper to access GIS safely (window.google conflicts with TS built-in)
function getGIS(): { accounts: GISAccounts } | undefined {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (window as any).google as { accounts: GISAccounts } | undefined;
}

/** Load the legacy GIS client only on a host without managed account login. */
let pendingIdentityScript: Promise<void> | null = null;
export function prepareLegacyGoogleAuth(): Promise<void> {
  if (getGIS()?.accounts?.oauth2) return Promise.resolve();
  if (pendingIdentityScript) return pendingIdentityScript;
  pendingIdentityScript = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    const finish = (loaded: boolean) => {
      clearTimeout(timer);
      script.onload = script.onerror = null;
      if (loaded && getGIS()?.accounts?.oauth2) { resolve(); return; }
      script.remove();
      reject(new Error("Googleのログイン機能を読み込めませんでした。ネットワークを確認してください。"));
    };
    const timer = setTimeout(() => finish(false), 10000);
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => finish(true);
    script.onerror = () => finish(false);
    document.head.appendChild(script);
  }).finally(() => { pendingIdentityScript = null; });
  return pendingIdentityScript;
}

// ─── Token management ────────────────────────────────────────────────────────
// アクセストークンは localStorage に永続化する。GISトークンは約1時間有効なので、
// 有効期限内のリロード・再訪はネットワーク往復なしで即復元できる（再ログイン不要）。

const TOKEN_KEY = "gdrive_access_token";
const TOKEN_EXP_KEY = "gdrive_token_expires_at";
const TOKEN_SOURCE_KEY = "gdrive_token_source";

let accessToken: string | null = null;
let tokenClient: TokenClient | null = null;
let tokenExpiresAt = 0;
// undefined selects the legacy browser/private-server flow. A null ID means signed out on the managed host.
let managedAccountId: string | null | undefined;
export function selectManagedDriveAccount(id: string | null | undefined) {
  if (managedAccountId === id) return;
  managedAccountId = id;
  accountGeneration++;
  revokeToken();
  if (id !== undefined) {
    localStorage.setItem(TOKEN_SOURCE_KEY, "account");
    localStorage.removeItem("gdrive_auto_reconnect_disabled");
  }
}
let tokenGeneration = 0;
let accountGeneration = 0;
const tokenListeners = new Set<() => void>();

/** GISとサーバー更新のどちらで取得しても、画面のログイン状態を揃える。 */
export function subscribeTokenChanges(listener: () => void): () => void {
  tokenListeners.add(listener);
  return () => { tokenListeners.delete(listener); };
}

// モジュール読み込み時に保存済みトークンを復元
try {
  const savedExp = Number(localStorage.getItem(TOKEN_EXP_KEY) ?? 0);
  const savedToken = localStorage.getItem(TOKEN_KEY);
  if (savedToken && Date.now() < savedExp) {
    accessToken = savedToken;
    tokenExpiresAt = savedExp;
  }
} catch {
  // localStorage 不可の環境では従来通りメモリのみ
}

export function persistToken(token: string, expiresAt: number, source?: "server" | "browser" | "account"): void {
  if (source === "browser") accountGeneration += 1;
  tokenGeneration += 1;
  accessToken = token;
  tokenExpiresAt = expiresAt;
  try {
    if (source === "account") {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(TOKEN_EXP_KEY);
    } else {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(TOKEN_EXP_KEY, String(expiresAt));
    }
    if (source) localStorage.setItem(TOKEN_SOURCE_KEY, source);
  } catch {
    /* ignore */
  }
  cachedBackupFolderId = null;
  tokenListeners.forEach(listener => listener());
}

export function getAccessToken(): string | null {
  if (accessToken && Date.now() < tokenExpiresAt) return accessToken;
  return null;
}

export function isTokenValid(): boolean {
  return !!accessToken && Date.now() < tokenExpiresAt;
}

/** トークンの有効期限(ms epoch)。未ログイン時は0 */
export function getTokenExpiresAt(): number {
  return accessToken ? tokenExpiresAt : 0;
}

// ─── Initialize GIS token client ─────────────────────────────────────────────

export function initGoogleAuth(
  onTokenReceived: (token: string) => void,
  onError: (error: string) => void
): void {
  const gis = getGIS();
  if (!gis?.accounts?.oauth2) {
    onError("Google Identity Services が読み込まれていません");
    return;
  }
  tokenClient = gis.accounts.oauth2.initTokenClient({
    client_id: GOOGLE_CLIENT_ID,
    scope: SCOPES,
    error_callback: ({ type }) => {
      flushTokenWaiters(false);
      onError(type === "popup_failed_to_open"
        ? "Googleの認証画面を開けませんでした。このサイトのポップアップを許可して、もう一度ログインしてください。"
        : type === "popup_closed"
          ? "Googleの認証画面が閉じられました。再度ログインして認証を完了してください。"
          : "Googleの認証を完了できませんでした。接続を確認して、もう一度ログインしてください。");
    },
    callback: (response: { access_token?: string; expires_in?: number | string; error?: string }) => {
      if (response.error) {
        flushTokenWaiters(false);
        onError(response.error);
        return;
      }
      if (response.access_token) {
        // 実際の有効期限(expires_in 秒)から5分手前を期限とする（既定3600秒）
        const expiresInSec = Number(response.expires_in ?? 3600);
        if (!Number.isFinite(expiresInSec) || expiresInSec <= 0) {
          flushTokenWaiters(false);
          onError("Googleから認証の有効期限を確認できませんでした。再度ログインしてください。");
          return;
        }
        const expiresAt = Date.now() + Math.max(expiresInSec - Math.min(300, expiresInSec / 10), 1) * 1000;
        persistToken(response.access_token, expiresAt, "browser");
        flushTokenWaiters(true);
        onTokenReceived(response.access_token);
      }
    },
  });
}

export function requestAccessToken(prompt = "", loginHint?: string): void {
  if (!tokenClient) throw new Error("Token client not initialized");
  accountGeneration += 1;
  tokenGeneration += 1; // 古いサーバー更新が手動のアカウント選択を上書きしない
  localStorage.setItem(TOKEN_SOURCE_KEY, "browser");
  localStorage.removeItem("gdrive_auto_reconnect_disabled");
  tokenClient.requestAccessToken(loginHint ? { prompt, login_hint: loginHint } : { prompt });
}

// ─── ジェスチャー時のトークン自動更新 ────────────────────────────────────────
// Drive API 呼び出し直前に期限を確認し、切れていればその場でサイレント再取得する。
// ユーザー操作（保存ボタン等）の文脈内で呼ばれるため、ポップアップブロックを回避できる。

let tokenWaiters: Array<(ok: boolean) => void> = [];

function flushTokenWaiters(ok: boolean): void {
  const ws = tokenWaiters;
  tokenWaiters = [];
  ws.forEach((w) => w(ok));
}

/**
 * 有効なトークンを保証する。期限切れならサイレント再取得を試み、結果を待つ。
 * @returns true=有効なトークンあり / false=再取得失敗（要手動ログイン）
 */
let pendingRefresh: Promise<boolean> | null = null;

export async function ensureFreshToken(timeoutMs = 15000, interactive = false): Promise<boolean> {
  if (localStorage.getItem("gdrive_auto_reconnect_disabled") === "1") return false;
  if (isTokenValid()) return true;
  if (pendingRefresh) return pendingRefresh;
  pendingRefresh = refreshToken(timeoutMs, interactive);
  try {
    return await pendingRefresh;
  } finally {
    pendingRefresh = null;
  }
}

async function refreshToken(timeoutMs: number, interactive: boolean): Promise<boolean> {
  const generation = tokenGeneration;

  if (managedAccountId !== undefined || localStorage.getItem(TOKEN_SOURCE_KEY) === "account") {
    if (!managedAccountId) return false;
    try {
      const token = await getAccountServiceToken(managedAccountId, "drive");
      if (generation !== tokenGeneration || !token) return false;
      persistToken(token.token, token.expiresAt, "account");
      return true;
    } catch { return false; }
  }

  // ★都度ログイン解消: サーバーがリフレッシュトークンを保持していれば、
  // ポップアップなしで新しいトークンを得られる。使えない環境では null が返り、
  // 下の従来どおりのGISポップアップにフォールバックする。
  try {
    const { getServerManagedToken } = await import("./driveServerAuth");
    // 手動でブラウザのGoogleアカウントを選んだ後は、別のサーバーアカウントへ自動で戻さない。
    const server = localStorage.getItem(TOKEN_SOURCE_KEY) === "browser" ? null : await getServerManagedToken();
    if (generation !== tokenGeneration) return isTokenValid();
    if (server) {
      persistToken(server.token, server.expiresAt, "server");
      return true;
    }
  } catch {
    /* フォールバックへ */
  }

  // 自動保存・起動時にポップアップを出さない。必要なら明示的なログイン操作へ案内する。
  if (!interactive || !tokenClient) return false;
  const wasLoggedIn = (() => {
    try {
      return localStorage.getItem("gdrive_logged_in") === "1";
    } catch {
      return false;
    }
  })();
  if (!wasLoggedIn) return false; // 一度もログインしていない場合は静かに失敗

  return new Promise<boolean>((resolve) => {
    const wrapped = (ok: boolean) => {
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      tokenWaiters = tokenWaiters.filter((w) => w !== wrapped);
      resolve(false);
    }, timeoutMs);
    tokenWaiters.push(wrapped);
    try {
      const hint = localStorage.getItem("gdrive_user_email") ?? undefined;
      requestAccessToken("", hint);
    } catch {
      clearTimeout(timer);
      tokenWaiters = tokenWaiters.filter((w) => w !== wrapped);
      resolve(false);
    }
  });
}

export function revokeToken(): void {
  tokenGeneration += 1;
  accessToken = null;
  tokenExpiresAt = 0;
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_EXP_KEY);
  } catch {
    /* ignore */
  }
  cachedBackupFolderId = null;
  tokenListeners.forEach(listener => listener());
}

/** 明示的なログアウト後は、サーバー連携から勝手にログインを復元しない。 */
export function disconnectDrive(): void {
  accountGeneration += 1;
  localStorage.setItem("gdrive_auto_reconnect_disabled", "1");
  revokeToken();
}

export async function reconnectDrive(): Promise<boolean> {
  accountGeneration += 1;
  revokeToken();
  localStorage.removeItem("gdrive_auto_reconnect_disabled");
  localStorage.setItem(TOKEN_SOURCE_KEY, "server");
  if (pendingRefresh) await pendingRefresh;
  return ensureFreshToken();
}

export async function requireDriveToken(): Promise<void> {
  if (!(await ensureFreshToken())) {
    throw new Error("Googleの接続を更新できませんでした。Google Driveの「ログイン／再接続」から接続し直してください。端末内のデータは保持されています。");
  }
}

export async function fetchUserEmail(token: string): Promise<string | null> {
  try {
    const resp = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    return typeof data.email === "string" ? data.email : null;
  } catch {
    return null;
  }
}

// ─── Drive API helpers ───────────────────────────────────────────────────────

async function fetchDrive(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const body = response.status === 204 ? null : await response.text();
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch {
    const reason = controller.signal.aborted
      ? "Googleの応答が時間内に届きませんでした。"
      : "Googleへの通信を完了できませんでした。";
    throw new Error(reason + (!init.method || init.method === "GET"
      ? "ネットワークを確認して再試行してください。"
      : "操作結果を確認できないため、保存先の状態を確認してから再試行してください。"));
  } finally {
    clearTimeout(timeout);
  }
}

function assertDriveAccount(expected: number) {
  if (expected !== accountGeneration) throw new Error("Googleアカウントが変わりました。保存先を確認して再試行してください。");
}

async function driveRequest(
  path: string,
  method: string,
  params?: Record<string, string>,
  body?: string,
  contentType?: string
): Promise<Response> {
  const account = accountGeneration;
  await requireDriveToken();
  assertDriveAccount(account);
  const token = getAccessToken();
  if (!token) throw new Error("アクセストークンがありません。再ログインしてください。");

  const url = new URL(`https://www.googleapis.com${path}`);
  if (params) {
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (contentType) headers["Content-Type"] = contentType;

  let res = await fetchDrive(url.toString(), {
    method,
    headers,
    body,
  });

  assertDriveAccount(account);
  // トークンが早期失効していた場合（401）は一度だけ再取得してリトライ
  if (res.status === 401) {
    revokeToken();
    if (await ensureFreshToken()) {
      assertDriveAccount(account);
      const fresh = getAccessToken();
      if (fresh) {
        headers["Authorization"] = `Bearer ${fresh}`;
        res = await fetchDrive(url.toString(), { method, headers, body });
      }
    }
  }

  assertDriveAccount(account);
  if (!res.ok) {
    throw new Error(res.status === 401
      ? "Googleの認証が切れました。Google Driveから再接続してください。"
      : `Google Driveへの操作に失敗しました (HTTP ${res.status})。接続を確認して再試行してください。`);
  }
  return res;
}

// ─── 【自動同期】 appDataFolder ──────────────────────────────────────────────
// 隠しフォルダへの保存。ユーザーが誤って削除しにくく、常に最新状態を保つ。

export interface DriveSnapshotFile {
  id: string; name: string; createdTime: string; modifiedTime: string; size: string; version: string;
}
interface DriveRevision { id: string; version: string }
const DRIVE_BASELINE_KEY = "gdrive_snapshot_baseline_v1";
let knownDriveHead: DriveRevision | null = null;
try {
  const saved = JSON.parse(localStorage.getItem(DRIVE_BASELINE_KEY) ?? "null");
  if (typeof saved?.id === "string" && typeof saved?.version === "string") knownDriveHead = saved;
} catch { /* A legacy ID without a version is not a trusted edit baseline. */ }
let uploadQueue: Promise<unknown> = Promise.resolve();

export class DriveConflictError extends Error {
  constructor() {
    super("Driveに、この端末で確認していない控えがあります。上書きはしていません。端末の控えをファイル保存し、Driveから使う控えを読み込んでください。別の内容は「マイドライブにバックアップ」で保管できます。");
    this.name = "DriveConflictError";
  }
}
function rememberDriveHead(revision: DriveRevision) {
  knownDriveHead = { id: revision.id, version: revision.version };
  try { localStorage.setItem(DRIVE_BASELINE_KEY, JSON.stringify(knownDriveHead)); } catch { /* On reload, fail closed until a cloud copy is read. */ }
}
function driveHead(): DriveRevision | null {
  // Another tab saving must not silently advance this tab's edit baseline.
  return knownDriveHead;
}

/** Completed immutable snapshots, newest first. Old versions are never silently pruned. */
export async function listDriveSnapshots(limit = 50): Promise<DriveSnapshotFile[]> {
  const files: DriveSnapshotFile[] = [];
  let pageToken: string | undefined;
  const wanted = Math.max(1, limit);
  do {
    const res = await driveRequest("/drive/v3/files", "GET", {
      spaces: "appDataFolder", fields: "nextPageToken,files(id,name,createdTime,modifiedTime,size,version)",
      q: `name = '${DRIVE_FILENAME}' and trashed = false`, orderBy: "modifiedTime desc,createdTime desc", pageSize: "100",
      ...(pageToken ? { pageToken } : {}),
    });
    const data = await res.json() as { files?: DriveSnapshotFile[]; nextPageToken?: string };
    if (!Array.isArray(data.files)) throw new Error("Driveの控え一覧を確認できませんでした。保存は行っていません。");
    for (const file of data.files) {
      if (file && typeof file.id === "string" && file.id && typeof file.name === "string" &&
          typeof file.createdTime === "string" && typeof file.modifiedTime === "string" && typeof file.size === "string" &&
          typeof file.version === "string" && /^\d+$/.test(file.version) &&
          Number.isFinite(Date.parse(file.createdTime)) && Number.isFinite(Date.parse(file.modifiedTime)) && Number(file.size) > 0) files.push(file);
    }
    pageToken = data.nextPageToken;
  } while (pageToken && files.length < wanted);
  // An older app can still PATCH the legacy singleton: its newer modification
  // must outrank newer-created immutable backups during migration.
  return files.sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime) || Date.parse(b.createdTime) - Date.parse(a.createdTime) || b.id.localeCompare(a.id)).slice(0, wanted);
}

export async function findDriveFile(): Promise<string | null> {
  return (await listDriveSnapshots(1))[0]?.id ?? null;
}

function sameSnapshot(a: string, b: string): boolean {
  try {
    const normalize = (raw: string) => {
      const value = JSON.parse(raw);
      if (value?.meta) delete value.meta.updatedAt;
      const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted)
        : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sorted(v)])) : v;
      return JSON.stringify(sorted(value));
    };
    return normalize(a) === normalize(b);
  } catch { return a === b; }
}

async function readDriveContent(fileId: string): Promise<string> {
  const res = await driveRequest(`/drive/v3/files/${encodeURIComponent(fileId)}`, "GET", { alt: "media" });
  return res.text();
}

async function readDriveRevision(fileId: string): Promise<DriveRevision> {
  const res = await driveRequest(`/drive/v3/files/${encodeURIComponent(fileId)}`, "GET", { fields: "id,version" });
  const revision = await res.json() as DriveRevision;
  if (revision.id !== fileId || typeof revision.version !== "string" || !/^\d+$/.test(revision.version)) {
    throw new Error("Driveの控えの版を確認できません。読み込みを中止しました。");
  }
  return revision;
}

async function readStableDriveContent(fileId: string): Promise<{ content: string; revision: DriveRevision }> {
  const before = await readDriveRevision(fileId);
  const content = await readDriveContent(fileId);
  const after = await readDriveRevision(fileId);
  if (before.version !== after.version) throw new DriveConflictError();
  return { content, revision: after };
}

/** One-way backup. Every successful save creates a new file; no Drive file is overwritten. */
export function uploadToDrive(content: string): Promise<string> {
  const queuedAccount = accountGeneration;
  const operation = uploadQueue.then(async () => {
    if (queuedAccount !== accountGeneration) throw new Error("Googleアカウントの接続が変わりました。保存先を確認して再試行してください。");
    await requireDriveToken();
    const assertSession = () => {
      if (!getAccessToken() || queuedAccount !== accountGeneration) throw new Error("Googleの接続が変わりました。保存先を確認して再試行してください。");
    };
    const existing = (await listDriveSnapshots(1))[0];
    assertSession();
    const baseline = driveHead();
    if (existing && (existing.id !== baseline?.id || existing.version !== baseline?.version)) {
      const remote = await readStableDriveContent(existing.id);
      if (!sameSnapshot(remote.content, content)) throw new DriveConflictError();
      assertSession();
      rememberDriveHead(remote.revision);
      return existing.id;
    }
    const boundary = "timetable_boundary_" + Date.now();
    const metadata = { name: DRIVE_FILENAME, mimeType: "application/json", parents: ["appDataFolder"], appProperties: { timetableSnapshot: "1" } };
    const body = [`--${boundary}`, "Content-Type: application/json; charset=UTF-8", "", JSON.stringify(metadata),
      `--${boundary}`, "Content-Type: application/json; charset=UTF-8", "", content, `--${boundary}--`].join("\r\n");
    assertSession();
    const res = await driveRequest("/upload/drive/v3/files", "POST", { uploadType: "multipart", fields: "id" }, body, `multipart/related; boundary=${boundary}`);
    const data = await res.json() as { id?: string };
    if (typeof data.id !== "string" || !data.id) throw new Error("Driveへの保存結果を確認できません。控え一覧を確認してください。");
    assertSession();
    const latest = (await listDriveSnapshots(1))[0];
    if (latest?.id !== data.id) throw new DriveConflictError();
    rememberDriveHead(latest);
    return data.id;
  });
  uploadQueue = operation.catch(() => {});
  return operation;
}

export async function downloadFromDrive(fileId: string, source: "snapshot" | "myDrive" = "snapshot"): Promise<string> {
  const account = accountGeneration;
  const { content, revision } = await readStableDriveContent(fileId);
  // Adopt a baseline only after validating a real timetable, not an arbitrary Drive response.
  const { deserializeTimetableFile } = await import("./timetableFile");
  deserializeTimetableFile(content);
  assertDriveAccount(account);
  if (source === "snapshot") rememberDriveHead(revision);
  return content;
}

export async function getDriveFileMetadata(
  fileId: string
): Promise<{ modifiedTime: string } | null> {
  try {
    const res = await driveRequest(`/drive/v3/files/${fileId}`, "GET", {
      fields: "id,name,modifiedTime",
    });
    return (await res.json()) as { modifiedTime: string };
  } catch {
    return null;
  }
}

// ─── 【手動バックアップ】 マイドライブ/時間割管理/ ────────────────────────────
// drive.file スコープ。日付付きファイル名でマイドライブに保存。
// Finder（Mac）やDriveウェブUIから確認・ダウンロード可能。

let cachedBackupFolderId: string | null = null;

async function findBackupFolders(): Promise<string[]> {
  const folderIds: string[] = [];
  let pageToken: string | undefined;
  do {
    const res = await driveRequest("/drive/v3/files", "GET", {
      q: `name = '${BACKUP_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
      fields: "nextPageToken,files(id)", spaces: "drive", orderBy: "createdTime",
      ...(pageToken ? { pageToken } : {}),
    });
    const page = await res.json() as { files?: { id: string }[]; nextPageToken?: string };
    if (!Array.isArray(page.files)) throw new Error("Google ドライブのバックアップ先を確認できませんでした。");
    for (const folder of page.files) {
      if (!folder?.id) throw new Error("Google ドライブのバックアップ先を確認できませんでした。");
      folderIds.push(folder.id);
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return folderIds;
}

async function getOrCreateBackupFolder(): Promise<string> {
  if (cachedBackupFolderId) return cachedBackupFolderId;
  const account = accountGeneration;
  const folders = await findBackupFolders();
  assertDriveAccount(account);
  if (folders.length) {
    cachedBackupFolderId = folders[0];
    return cachedBackupFolderId;
  }
  const res = await driveRequest("/drive/v3/files", "POST", undefined, JSON.stringify({
    name: BACKUP_FOLDER_NAME, mimeType: "application/vnd.google-apps.folder",
  }), "application/json");
  const folder = await res.json() as { id?: string };
  assertDriveAccount(account);
  if (!folder.id) throw new Error("Google ドライブのバックアップ先を作成できませんでした。");
  cachedBackupFolderId = folder.id;
  return cachedBackupFolderId;
}

/**
 * マイドライブ/時間割管理/ に日付付きバックアップファイルを作成する。
 * 上書きせず毎回新規作成（世代管理）。
 * @returns 作成されたファイルのID
 */
export async function backupToDrive(
  content: string,
  titleHint = "時間割"
): Promise<{ fileId: string; fileName: string; folderName: string }> {
  const account = accountGeneration;
  await requireDriveToken();
  assertDriveAccount(account);
  const folderId = await getOrCreateBackupFolder();
  assertDriveAccount(account);

  // 日付付きファイル名: 時間割_2026-05-09_1430.timetable
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const datePart = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}`;
  const safeName = titleHint.replace(/[/\\:*?"<>|]/g, "_");
  const fileName = `${safeName}_${datePart}_${timePart}.timetable`;

  const boundary = "timetable_backup_" + Date.now();
  const body = [
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    JSON.stringify({ name: fileName, parents: [folderId] }),
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    content,
    `--${boundary}--`,
  ].join("\r\n");

  const res = await driveRequest("/upload/drive/v3/files", "POST",
    { uploadType: "multipart", fields: "id,name" }, body, `multipart/related; boundary=${boundary}`);

  const data = (await res.json()) as { id: string; name: string };
  if (!data.id || !data.name) throw new Error("Google ドライブへの保存結果を確認できませんでした。控えの一覧を更新してください。");
  return { fileId: data.id, fileName: data.name, folderName: BACKUP_FOLDER_NAME };
}

/**
 * マイドライブ/時間割管理/ 内のバックアップファイル一覧を取得する（新しい順）
 */
export async function listBackupFiles(): Promise<
  { id: string; name: string; modifiedTime: string }[]
> {
  const account = accountGeneration;
  const folderIds = await findBackupFolders();
  const files: { id: string; name: string; modifiedTime: string }[] = [];
  for (const folderId of folderIds) {
    let pageToken: string | undefined;
    do {
      assertDriveAccount(account);
      const res = await driveRequest("/drive/v3/files", "GET", {
        q: `'${folderId}' in parents and trashed = false`,
        fields: "nextPageToken,files(id,name,modifiedTime)",
        orderBy: "modifiedTime desc", spaces: "drive",
        ...(pageToken ? { pageToken } : {}),
      });
      const data = await res.json() as { files?: typeof files; nextPageToken?: string };
      if (!Array.isArray(data.files)) throw new Error("Google ドライブのバックアップ一覧を確認できませんでした。");
      files.push(...data.files);
      pageToken = data.nextPageToken;
    } while (pageToken);
  }
  assertDriveAccount(account);
  return files;
}

export interface RestorableDriveBackup {
  id: string;
  name: string;
  modifiedTime: string;
  source: "snapshot" | "myDrive";
}

/** Keep both generations of backups discoverable, including when one storage location is unavailable. */
export async function listRestorableDriveBackups(includeSnapshots: boolean) {
  const account = accountGeneration;
  const [manual, snapshots] = await Promise.allSettled([listBackupFiles(), includeSnapshots ? listDriveSnapshots(Infinity) : Promise.resolve([])]);
  assertDriveAccount(account);
  if (manual.status === "rejected" && (!includeSnapshots || snapshots.status === "rejected")) throw manual.reason;
  const files: RestorableDriveBackup[] = [];
  if (manual.status === "fulfilled") {
    for (const file of manual.value) {
      if (file?.id && isTimetableFileName(file.name) && Number.isFinite(Date.parse(file.modifiedTime))) {
        files.push({ ...file, source: "myDrive" });
      }
    }
  }
  if (snapshots.status === "fulfilled") {
    for (const file of snapshots.value) files.push({ ...file, source: "snapshot" });
  }
  files.sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime) || b.id.localeCompare(a.id));
  return { files, incomplete: manual.status === "rejected" || snapshots.status === "rejected" };
}

// ─── 【Googleカレンダー出力】 ────────────────────────────────────────────────

class CalendarAccountChanged extends Error {}
let managedCalendarId: string | null | undefined;
let calendarGeneration = 0;
export function selectManagedCalendarAccount(id: string | null | undefined) {
  if (managedCalendarId !== id) { managedCalendarId = id; calendarGeneration++; }
}
async function calendarRequestForAccount() {
  const generation = calendarGeneration;
  const legacyGeneration = accountGeneration;
  const id = managedCalendarId;
  const token = id === undefined ? getAccessToken() : id ? (await getAccountServiceToken(id, "calendar"))?.token : null;
  if (!token) throw new Error("Googleカレンダーに接続できません。カレンダーを連携してから再度お試しください。");
  return (url: string, init: RequestInit = {}) => {
    if (generation !== calendarGeneration || (id === undefined && legacyGeneration !== accountGeneration)) {
      throw new CalendarAccountChanged("Googleアカウントが変わりました。出力先を確認してください。");
    }
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + token);
    return fetchDrive(url, { ...init, headers });
  };
}

export interface CalendarEvent {
  summary: string;
  description?: string;
  start: { dateTime?: string; date?: string; timeZone?: string };
  end: { dateTime?: string; date?: string; timeZone?: string };
  colorId?: string;
  /** 重複防止用のUID */
  uid?: string;
}

export interface CalendarInsertResult {
  inserted: number;
  updated: number;
  errors: number;
  calendarId: string;
}

/**
 * Googleカレンダーに複数イベントを追加する。
 * 進捗コールバック付き。
 */
/**
 * 既存のtimetableUidを持つイベントを検索して返す\uff08重複防止用\uff09
 */
async function fetchExistingUids(
  calendarId: string,
  calendarRequest: Awaited<ReturnType<typeof calendarRequestForAccount>>,
  timeMin: string,
  timeMax: string
): Promise<Map<string, string>> {
  const uidToEventId = new Map<string, string>();
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({
      privateExtendedProperty: "timetableApp=1",
      timeMin,
      timeMax,
      maxResults: "2500",
      singleEvents: "true",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await calendarRequest(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${params}`,
      {}
    );
    if (!res.ok) throw new Error(`Googleカレンダーの一覧取得に失敗しました (HTTP ${res.status})。変更処理は開始していません。`);
    const data = await res.json() as {
      items: { id: string; extendedProperties?: { private?: { timetableUid?: string } } }[];
      nextPageToken?: string;
    };
    for (const item of data.items ?? []) {
      const uid = item.extendedProperties?.private?.timetableUid;
      if (uid) uidToEventId.set(uid, item.id);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);
  return uidToEventId;
}

/**
 * Googleカレンダーに複数イベントを追加する。
 * UID が一致する既存イベントがあれば更新\uff08重複防止\uff09。
 * 進捗コールバック付き。
 */
export async function insertCalendarEvents(
  events: CalendarEvent[],
  calendarId = "primary",
  onProgress?: (done: number, total: number) => void
): Promise<CalendarInsertResult> {
  const calendarRequest = await calendarRequestForAccount();
  let inserted = 0;
  let updated = 0;
  let errors = 0;

  // 重複チェック: イベントの日付範囲を計算
  const allDates = events.flatMap(e => [
    e.start.date ?? e.start.dateTime?.slice(0, 10) ?? "",
    e.end.date ?? e.end.dateTime?.slice(0, 10) ?? "",
  ]).filter(Boolean);
  const timeMin = allDates.length > 0
    ? `${allDates.reduce((a, b) => a < b ? a : b)}T00:00:00+09:00`
    : new Date().toISOString();
  const timeMax = allDates.length > 0
    ? `${allDates.reduce((a, b) => a > b ? a : b)}T23:59:59+09:00`
    : new Date(Date.now() + 86400000 * 365).toISOString();

  // 既存UIDマップを取得
  const existingUids = await fetchExistingUids(calendarId, calendarRequest, timeMin, timeMax);

  for (let i = 0; i < events.length; i++) {
    const { uid, ...eventWithoutUid } = events[i];
    const existingId = uid ? existingUids.get(uid) : undefined;

    const eventBody = {
      ...eventWithoutUid,
      extendedProperties: {
        private: {
          timetableApp: "1",
          ...(uid ? { timetableUid: uid } : {}),
        },
      },
    };

    try {
      let res: Response;
      if (existingId) {
        res = await calendarRequest(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${existingId}`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(eventBody),
          }
        );
        if (res.ok) updated++; else errors++;
      } else {
        res = await calendarRequest(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(eventBody),
          }
        );
        if (res.ok) inserted++; else errors++;
      }
    } catch (error) {
      if (error instanceof CalendarAccountChanged) throw error;
      errors++;
    }
    onProgress?.(i + 1, events.length);
    if (i < events.length - 1) {
      await new Promise(r => setTimeout(r, 60));
    }
  }
  return { inserted, updated, errors, calendarId };
}

/**
 * ユーザーが書き込み可能なカレンダー一覧を取得する（カレンダー選択ダイアログ用）
 */
export async function listCalendars(): Promise<
  { id: string; summary: string; primary?: boolean; backgroundColor?: string }[]
> {
  const calendarRequest = await calendarRequestForAccount();

  const res = await calendarRequest(
    "https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=writer",
    {}
  );
  if (!res.ok) {
    throw new Error(`カレンダーの一覧を取得できませんでした（HTTP ${res.status}）。カレンダーの接続を確認してください。`);
  }
  const data = (await res.json()) as {
    items: { id: string; summary: string; primary?: boolean; backgroundColor?: string }[];
  };
  return data.items ?? [];
}

export interface CalendarDeleteResult {
  deleted: number;
  errors: number;
  calendarId: string;
}

/**
 * timetableApp=1 タグが付いたイベントを指定カレンダーから一括削除する。
 * timeMin / timeMax で削除範囲を絞ることができる。
 */
export async function deleteCalendarEvents(
  calendarId = "primary",
  timeMin?: string,
  timeMax?: string,
  onProgress?: (done: number, total: number) => void
): Promise<CalendarDeleteResult> {
  const calendarRequest = await calendarRequestForAccount();

  // 対象イベントを収集
  const eventIds: string[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({
      privateExtendedProperty: "timetableApp=1",
      maxResults: "2500",
      singleEvents: "true",
    });
    if (timeMin) params.set("timeMin", timeMin);
    if (timeMax) params.set("timeMax", timeMax);
    if (pageToken) params.set("pageToken", pageToken);

    const res = await calendarRequest(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${params}`,
      {}
    );
    if (!res.ok) throw new Error(`Googleカレンダーの一覧取得に失敗しました (HTTP ${res.status})。変更処理は開始していません。`);
    const data = await res.json() as {
      items: { id: string }[];
      nextPageToken?: string;
    };
    for (const item of data.items ?? []) {
      eventIds.push(item.id);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  let deleted = 0;
  let errors = 0;

  for (let i = 0; i < eventIds.length; i++) {
    try {
      const res = await calendarRequest(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${eventIds[i]}`,
        {
          method: "DELETE",
        }
      );
      if (res.ok || res.status === 204 || res.status === 410) {
        deleted++;
      } else {
        errors++;
      }
    } catch (error) {
      if (error instanceof CalendarAccountChanged) throw error;
      errors++;
    }
    onProgress?.(i + 1, eventIds.length);
    if (i < eventIds.length - 1) {
      await new Promise(r => setTimeout(r, 60));
    }
  }
  return { deleted, errors, calendarId };
}

/**
 * 期間内のすべてのイベントを削除する（タグなし古いイベントも対象）。
 * timeMin / timeMax は必須。
 */
export async function deleteCalendarEventsInRange(
  calendarId = "primary",
  timeMin: string,
  timeMax: string,
  onProgress?: (done: number, total: number) => void
): Promise<CalendarDeleteResult> {
  const calendarRequest = await calendarRequestForAccount();
  const eventIds: string[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({
      maxResults: "2500",
      singleEvents: "true",
      timeMin,
      timeMax,
    });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await calendarRequest(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${params}`,
      {}
    );
    if (!res.ok) throw new Error(`Googleカレンダーの一覧取得に失敗しました (HTTP ${res.status})。変更処理は開始していません。`);
    const data = await res.json() as { items: { id: string }[]; nextPageToken?: string };
    for (const item of data.items ?? []) eventIds.push(item.id);
    pageToken = data.nextPageToken;
  } while (pageToken);
  let deleted = 0;
  let errors = 0;
  for (let i = 0; i < eventIds.length; i++) {
    try {
      const res = await calendarRequest(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${eventIds[i]}`,
        { method: "DELETE" }
      );
      if (res.ok || res.status === 204 || res.status === 410) deleted++;
      else errors++;
    } catch (error) {
      if (error instanceof CalendarAccountChanged) throw error;
      errors++;
    }
    onProgress?.(i + 1, eventIds.length);
    if (i < eventIds.length - 1) await new Promise(r => setTimeout(r, 60));
  }
  return { deleted, errors, calendarId };
}

/** Drive上の特定ファイルを削除する */
export async function deleteDriveFile(fileId: string): Promise<void> {
  await driveRequest(`/drive/v3/files/${encodeURIComponent(fileId)}`, "DELETE");
}
