// GoogleDriveContext: manages Google Drive login state, auto-sync, and backup
// Uses GIS implicit token flow (client_id only, no client_secret in frontend)
//
// 設計:
//   syncToDrive      → appDataFolder（隠しフォルダ）への自動同期
//   backupToMyDrive  → マイドライブ/時間割管理/ への手動バックアップ（日付付きファイル名）
//   loadFromDrive    → appDataFolder から復元

import {
  createContext,
  useContext,
  useState,
  useCallback,
  useRef,
  useEffect,
  type ReactNode,
} from "react";
import {
  selectManagedDriveAccount,
  revokeToken,
  selectManagedCalendarAccount,
  initGoogleAuth,
  prepareLegacyGoogleAuth,
  requestAccessToken,
  disconnectDrive,
  isTokenValid,
  getTokenExpiresAt,
  ensureFreshToken,
  requireDriveToken,
  subscribeTokenChanges,
  fetchUserEmail,
  findDriveFile,
  uploadToDrive,
  downloadFromDrive,
  backupToDrive,
  listBackupFiles,
  DriveConflictError,
} from "@/lib/googleDrive";
import { serializeTimetableFile, deserializeTimetableFile } from "@/lib/timetableFile";
import type { GoogleService } from "@shared/googleServices";
import { toast } from "sonner";
import { fetchAccountStatus, inTimetableWebView, usesAccountSync, startGoogleAccountLogin, takeAccountReturnDialog, logoutGoogleAccount, type AccountStatus } from "@/lib/googleAccount";
import { getSyncConfig, setSyncConfig } from "@/lib/timetableSync";
import type { TimetableFile } from "@/lib/timetableFile";
import type { OverrideOp } from "@/lib/timetable";

// currentFile + 生の allOps（未保存の編集含む）から、Driveアップロード用の
// 最新スナップショットを組み立てる。
// 複数学期ファイルの場合、semestersが未設定/空配列でも [] へ強制しない
// （旧形式の単一学期ファイルを壊さないため）。activeSemesterIndex に該当する
// 学期のみ ops を最新化し、他の学期のデータには触れない。
function buildFileWithFreshOps(
  file: TimetableFile,
  allOps: unknown[],
  activeSemesterIndex: number
): TimetableFile {
  const ops = allOps as OverrideOp[];
  return {
    ...file,
    ops,
    ...(file.semesters && file.semesters.length > 0
      ? {
          semesters: file.semesters.map((s, i) =>
            i === activeSemesterIndex ? { ...s, ops } : s
          ),
        }
      : {}),
  };
}

// ─── Types ───────────────────────────────────────────────────────────────────

export type SyncStatus =
  | "idle"
  | "syncing"
  | "synced"
  | "error"
  | "conflict";

export type BackupStatus = "idle" | "backing_up" | "done" | "error";

export interface BackupFile {
  id: string;
  name: string;
  modifiedTime: string;
}

export interface GoogleDriveContextValue {
  accountStatus: AccountStatus | null;
  signInAccount: () => void;
  calendarConnected: boolean;
  loginCalendar: () => void;
  isLoggedIn: boolean;
  /** ページリロード後のサイレントログイン復元中フラグ */
  isRestoringLogin: boolean;
  /** サイレントログイン復元が失敗したフラグ（手動再ログインが必要） */
  silentRestoreFailed: boolean;
  /** 自動同期ステータス（appDataFolder） */
  syncStatus: SyncStatus;
  lastSyncedAt: Date | null;
  syncError: string | null;
  /** 手動バックアップステータス（マイドライブ） */
  backupStatus: BackupStatus;
  lastBackupAt: Date | null;
  backupError: string | null;
  login: () => void;
  /** アカウント再同意（再認証）— 既ログイン時でも consent 画面を再表示 */
  relogin: () => void;
  /** サードパーティCookieの許可をブラウザに要求（Storage Access API） */
  requestCookieAccess: () => Promise<boolean>;
  logout: () => void;
  /** 【自動同期】appDataFolderへアップロード */
  syncToDrive: (file: TimetableFile, allOps: unknown[], activeSemesterIndex?: number) => Promise<void>;
  /** 【手動バックアップ】マイドライブ/時間割管理/に日付付きファイルを作成 */
  backupToMyDrive: (file: TimetableFile, allOps: unknown[], activeSemesterIndex?: number) => Promise<{ fileName: string; folderName: string } | null>;
  /** appDataFolderからダウンロードして復元 */
  loadFromDrive: (snapshotId?: string) => Promise<{ file: TimetableFile; warnings: string[] } | null>;
  /** バックアップファイル一覧を取得 */
  getBackupFiles: () => Promise<BackupFile[]>;
  /** appDataFolderにファイルがあるか確認 */
  hasDriveFile: () => Promise<boolean>;
}

// ─── Context ─────────────────────────────────────────────────────────────────

const GoogleDriveContext = createContext<GoogleDriveContextValue | null>(null);

export function useGoogleDrive(): GoogleDriveContextValue {
  const ctx = useContext(GoogleDriveContext);
  if (!ctx) throw new Error("useGoogleDrive must be used within GoogleDriveProvider");
  return ctx;
}

// ─── Provider ────────────────────────────────────────────────────────────────

const LOGGED_IN_KEY = "gdrive_logged_in";
const USER_EMAIL_KEY = "gdrive_user_email";

export function GoogleDriveProvider({ children }: { children: ReactNode }) {
  const [accountStatus, setAccountStatus] = useState<AccountStatus | null>(null);
  const accountStatusRef = useRef<AccountStatus | null>(null);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [isRestoringLogin, setIsRestoringLogin] = useState(true);
  const [silentRestoreFailed, setSilentRestoreFailed] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("idle");
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [backupStatus, setBackupStatus] = useState<BackupStatus>("idle");
  const [lastBackupAt, setLastBackupAt] = useState<Date | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const gisReadyRef = useRef(false);
  const [gisAttempt, setGisAttempt] = useState(0);
  const tokenRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const uploadGenerationRef = useRef(0);

  // GISとサーバー更新が共通のトークン通知を使う。起動・復帰・期限切れ時は
  // サーバー更新だけを試し、Googleポップアップは明示的なログイン操作で開く。
  useEffect(() => {
    let disposed = false;
    const onTokenChanged = () => {
      if (disposed) return;
      if (tokenRefreshTimerRef.current) clearTimeout(tokenRefreshTimerRef.current);
      const valid = isTokenValid();
      setIsLoggedIn(valid);
      if (!valid) return;
      setIsRestoringLogin(false);
      setSilentRestoreFailed(false);
      setSyncError(null);
      localStorage.setItem(LOGGED_IN_KEY, "1");
      const msUntilRefresh = Math.max(getTokenExpiresAt() - Date.now(), 1000);
      tokenRefreshTimerRef.current = setTimeout(() => { void restore(); }, msUntilRefresh);
    };
    let latestRestore = 0;
    const restore = async () => {
      const request = ++latestRestore;
      const status = await fetchAccountStatus();
      if (disposed || request !== latestRestore) return;
      if (status) {
        const previous = accountStatusRef.current?.account;
        if (previous && previous.id === status.account?.id && previous.driveAppDataLinked !== status.account.driveAppDataLinked) {
          revokeToken();
        }
        accountStatusRef.current = status; setAccountStatus(status);
        const managed = usesAccountSync(status);
        selectManagedDriveAccount(managed ? (status.account?.driveLinked ? status.account.id : null) : undefined);
        selectManagedCalendarAccount(managed ? (status.account?.calendarLinked ? status.account.id : null) : undefined);
        if (managed && !status.account?.driveLinked) {
          setIsLoggedIn(false); setIsRestoringLogin(false); setSilentRestoreFailed(false);
          return;
        }
      } else if (usesAccountSync(accountStatusRef.current) || localStorage.getItem("gdrive_token_source") === "account") {
        setIsRestoringLogin(false);
        setSilentRestoreFailed(!isTokenValid());
        return;
      }
      const wasLoggedIn = localStorage.getItem(LOGGED_IN_KEY) === "1";
      const ok = await ensureFreshToken();
      if (disposed || request !== latestRestore) return;
      setIsRestoringLogin(false);
      if (ok) onTokenChanged();
      else {
        setIsLoggedIn(false);
        setSilentRestoreFailed(wasLoggedIn);
        if (wasLoggedIn) setSyncError("Googleへの再接続が必要です。端末内のデータは保持されています。");
      }
    };
    const resultUrl = new URL(window.location.href);
    const result = resultUrl.searchParams.get("google_account");
    if (result) {
      resultUrl.searchParams.delete("google_account");
      window.history.replaceState(null, "", resultUrl);
      const dialog = takeAccountReturnDialog();
      if (dialog) window.dispatchEvent(new CustomEvent("app:menu", { detail: dialog }));
      if (result === "connected") toast.success("Googleアカウントに接続しました");
      else if (result === "cancelled") toast.info("必要な権限が許可されなかったため、Google連携を完了できませんでした。");
      else toast.error("Googleへの接続を完了できませんでした。再度ログインしてください。");
    }
    const unsubscribe = subscribeTokenChanges(onTokenChanged);
    void restore();
    const onAccount = (event: StorageEvent) => {
      if (event.key !== "timetable.account.event") return;
      try {
        const result = JSON.parse(event.newValue || "{}").result;
        if (result === "connected") toast.success("Googleアカウントに接続しました");
        else if (result === "cancelled" || result === "failed") toast.error("Google連携を完了できませんでした。再度ログインしてください。");
      } catch { /* A notification only prompts revalidation with the server. */ }
      void restore();
    };
    window.addEventListener("storage", onAccount);
    window.addEventListener("timetable:google-services", restore);
    const onVisible = () => {
      if (document.visibilityState === "visible") void restore();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      unsubscribe();
      window.removeEventListener("storage", onAccount);
      window.removeEventListener("timetable:google-services", restore);
      document.removeEventListener("visibilitychange", onVisible);
      if (tokenRefreshTimerRef.current) clearTimeout(tokenRefreshTimerRef.current);
    };
  }, []);

  useEffect(() => {
    gisReadyRef.current = false;
    if (accountStatus?.configured !== false || usesAccountSync(accountStatus) || inTimetableWebView()) return;
    let disposed = false;
    void prepareLegacyGoogleAuth().then(() => {
      if (disposed) return;
      initGoogleAuth(
        token => {
          void fetchUserEmail(token).then(email => {
            if (email) localStorage.setItem(USER_EMAIL_KEY, email);
          });
        },
        err => {
          setSyncError(`Googleへの接続に失敗しました: ${err}`);
          setSilentRestoreFailed(true);
        }
      );
      gisReadyRef.current = true;
    }).catch(() => { /* A user-initiated login below retries loading the script. */ });
    return () => { disposed = true; };
  }, [accountStatus?.configured, gisAttempt]);

  const loginService = useCallback((service: GoogleService) => {
    if (inTimetableWebView()) {
      toast.info("「端末間で同期」からブラウザー版を開くと、Google連携を利用できます。");
      return;
    }
    if (accountStatusRef.current?.configured) { startGoogleAccountLogin(service); return; }
    if (usesAccountSync(accountStatusRef.current)) {
      toast.error("Googleとの接続を確認できません。オンラインにして、もう一度お試しください。");
      return;
    }
    if (!gisReadyRef.current) {
      setGisAttempt(attempt => attempt + 1);
      const message = "Googleのログイン機能の準備中です。ネットワークを確認し、しばらくしてからもう一度押してください。";
      setSyncError(message);
      toast.error(message);
      return;
    }
    setSilentRestoreFailed(false);
    try { requestAccessToken("consent"); }
    catch {
      const message = "Googleの認証画面を開けませんでした。接続を確認して、もう一度ログインしてください。";
      setSyncError(message);
      toast.error(message);
    }
  }, []);

  // アカウント再同意（再認証）— 既ログイン時でも consent 画面を再表示
  const login = useCallback(() => loginService("drive"), [loginService]);
  const loginCalendar = useCallback(() => loginService("calendar"), [loginService]);
  const relogin = login;

  // Storage Access API でサードパーティCookieの許可をブラウザに要求
  const requestCookieAccess = useCallback(async (): Promise<boolean> => {
    try {
      if (typeof document.requestStorageAccess === "function") {
        await document.requestStorageAccess();
        toast.success("Cookieへのアクセスが許可されました。再ログインをお試しください。");
        return true;
      } else {
        toast.info("このブラウザはStorage Access APIに対応していません。ブラウザの設定でサードパーティCookieを許可してください。");
        return false;
      }
    } catch {
      toast.error("Cookieへのアクセスが拒否されました。ブラウザの設定でサードパーティCookieを許可してください。");
      return false;
    }
  }, []);

  const logout = useCallback(async () => {
    if (accountStatusRef.current?.configured) {
      try { await logoutGoogleAccount(); }
      catch { toast.error("ログアウトできませんでした。接続を確認して再試行してください。"); return; }
      const status = { ...accountStatusRef.current, account: null };
      accountStatusRef.current = status; setAccountStatus(status);
      selectManagedDriveAccount(null);
      selectManagedCalendarAccount(null);
      localStorage.setItem("timetable.account.event", JSON.stringify({ result: "logout", id: Date.now() }));
      if (getSyncConfig().accountId) setSyncConfig({ enabled: false });
    }
    if (tokenRefreshTimerRef.current) {
      clearTimeout(tokenRefreshTimerRef.current);
      tokenRefreshTimerRef.current = null;
    }
    disconnectDrive();
    setIsLoggedIn(false);
    setSyncStatus("idle");
    setLastSyncedAt(null);
    setSyncError(null);
    setBackupStatus("idle");
    setLastBackupAt(null);
    setBackupError(null);
    localStorage.removeItem(LOGGED_IN_KEY);
    localStorage.removeItem(USER_EMAIL_KEY);
  }, []);

  const syncToDrive = useCallback(
    async (file: TimetableFile, allOps: unknown[], activeSemesterIndex = 0) => {
      const generation = ++uploadGenerationRef.current;
      setSyncStatus("syncing");
      setSyncError(null);
      try {
        await requireDriveToken();
        const fileWithOps = buildFileWithFreshOps(file, allOps, activeSemesterIndex);
        const content = serializeTimetableFile(fileWithOps);
        await uploadToDrive(content);
        if (generation === uploadGenerationRef.current) {
          setSyncStatus("synced");
          setLastSyncedAt(new Date());
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (generation === uploadGenerationRef.current) {
          setSyncError(msg);
          setSyncStatus(e instanceof DriveConflictError ? "conflict" : "error");
        }
        throw e;
      }
    },
    []
  );

  const loadFromDrive = useCallback(async (snapshotId?: string): Promise<{
    file: TimetableFile;
    warnings: string[];
  } | null> => {
    setSyncStatus("syncing");
    setSyncError(null);
    try {
      await requireDriveToken();
      const fileId = snapshotId ?? await findDriveFile();
      if (!fileId) {
        setSyncStatus("idle");
        return null;
      }
      const content = await downloadFromDrive(fileId);
      const result = deserializeTimetableFile(content);
      setSyncStatus("synced");
      setLastSyncedAt(new Date());
      return { file: result.file, warnings: result.warnings };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSyncError(msg);
      setSyncStatus("error");
      throw e;
    }
  }, []);

  // 【手動バックアップ】マイドライブ/時間割管理/ に日付付きファイルを作成
  const backupToMyDrive = useCallback(
    async (
      file: TimetableFile,
      allOps: unknown[],
      activeSemesterIndex = 0
    ): Promise<{ fileName: string; folderName: string } | null> => {
      setBackupStatus("backing_up");
      setBackupError(null);
      try {
        await requireDriveToken();
        const fileWithOps = buildFileWithFreshOps(file, allOps, activeSemesterIndex);
        const content = serializeTimetableFile(fileWithOps);
        const titleHint = file.meta?.title ?? "時間割";
        const result = await backupToDrive(content, titleHint);
        setBackupStatus("done");
        setLastBackupAt(new Date());
        return { fileName: result.fileName, folderName: result.folderName };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setBackupError(msg);
        setBackupStatus("error");
        throw e;
      }
    },
    []
  );

  // バックアップファイル一覧を取得
  const getBackupFiles = useCallback(async (): Promise<BackupFile[]> => {
    return await listBackupFiles();
  }, []);

  const hasDriveFile = useCallback(async (): Promise<boolean> => {
    await requireDriveToken();
    const id = await findDriveFile();
    return !!id;
  }, []);

  return (
    <GoogleDriveContext.Provider
      value={{
        accountStatus,
        signInAccount: () => startGoogleAccountLogin(),
        calendarConnected: accountStatus?.configured ? Boolean(accountStatus.account?.calendarLinked) : isLoggedIn,
        loginCalendar,
        isLoggedIn,
        isRestoringLogin,
        silentRestoreFailed,
        relogin,
        requestCookieAccess,
        syncStatus,
        lastSyncedAt,
        syncError,
        backupStatus,
        lastBackupAt,
        backupError,
        login,
        logout,
        syncToDrive,
        backupToMyDrive,
        loadFromDrive,
        getBackupFiles,
        hasDriveFile,
      }}
    >
      {children}
    </GoogleDriveContext.Provider>
  );
}
