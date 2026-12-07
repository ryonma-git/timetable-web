import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Loader2, Smartphone, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { useTimetable } from "@/contexts/TimetableContext";
import { downloadTimetableFile } from "@/lib/timetableFile";
import { ACCOUNT_SITE, disconnectGoogleService, inTimetableWebView, usesAccountSync } from "@/lib/googleAccount";
import { AccountRecoveryCopies } from "./AccountRecoveryCopies";
import { useGoogleDrive } from "@/contexts/GoogleDriveContext";
import { useSync } from "@/contexts/SyncContext";
import { useLanguage } from "@/contexts/LanguageContext";

interface Props { open: boolean; onClose: () => void }
const stateLabel = {
  idle: ["同期を確認していません", "Sync has not been checked"],
  checking: ["接続を確認中…", "Checking the connection…"],
  pulling: ["保存された時間割を確認中…", "Checking your saved timetable…"],
  pushing: ["変更を送信中…", "Sending changes…"],
  pending: ["変更を送信待ち", "Changes are waiting to sync"],
  synced: ["同期済み", "Up to date"],
  offline: ["接続できません", "Unable to connect"],
  error: ["同期を確認してください", "Check sync"],
  conflict: ["使う時間割を選んでください", "Choose which timetable to use"],
};
export function SyncSettingsDialog({ open, onClose }: Props) {
  const sync = useSync();
  const ja = useLanguage().language === "ja";
  const { currentSnapshot } = useTimetable();
  const { accountStatus, signInAccount, logout, isRestoringLogin } = useGoogleDrive();
  const native = inTimetableWebView();
  const managed = usesAccountSync(accountStatus);
  const account = accountStatus?.account;
  const accountEnabled = Boolean(account && sync.config.accountId === account.id && sync.config.enabled);
  const legacyEnabled = sync.config.enabled && !sync.config.accountId;
  const showLegacySettings = (!managed && (accountStatus !== null || !isRestoringLogin)) || legacyEnabled || !!sync.config.serverUrl || !!sync.config.token;
  const [serverUrl, setServerUrl] = useState("");
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) { setServerUrl(sync.config.serverUrl); setToken(sync.config.token); }
  }, [open, sync.config.serverUrl, sync.config.token]);
  const saveFields = (): boolean => {
    const url = serverUrl.trim();
    if (url) {
      try {
        const parsed = new URL(url);
        if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || !/^\/?$/.test(parsed.pathname)) throw new Error();
        if (location.protocol === "https:" && parsed.protocol === "http:") {
          toast.error("HTTPSで開いたアプリからHTTPサーバへは接続できません。サーバと同じURLでアプリを開くかHTTPSを使ってください"); return false;
        }
      } catch { toast.error("サーバURLは http://名前:ポート または https://名前 の形式で入力してください"); return false; }
    }
    sync.updateConfig({ serverUrl: url, token, accountId: "", ...(sync.config.accountId ? { enabled: false } : {}) });
    return true;
  };
  const diagnose = async () => {
    if (!saveFields()) return;
    setBusy(true); try { await sync.checkHealth(); } finally { setBusy(false); }
  };
  const autoConfigure = async () => {
    if (!saveFields()) return;
    setBusy(true);
    try {
      const value = await sync.autoConfigureFromLocal();
      if (value) { setToken(value); toast.success("トークンを設定しました"); await sync.checkHealth(); }
      else toast.error("自動取得は明示的に許可した開発環境専用です。配布版ではサーバー管理者が設定したトークンを入力してください");
    } finally { setBusy(false); }
  };
  const networkBusy = ["checking", "pulling", "pushing"].includes(sync.state);
  return <Dialog open={open} onOpenChange={o => !o && onClose()}>
    <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
      <DialogHeader><DialogTitle className="flex items-center gap-2"><Smartphone className="h-5 w-5" />{ja ? "端末間で同期" : "Sync across devices"}</DialogTitle></DialogHeader>
      <div className="space-y-4">
        {native && <div className="space-y-2 rounded-lg border p-3">
          <p className="text-sm font-semibold">{ja ? "ブラウザー版で同期する" : "Sync in your browser"}</p>
          <p className="text-sm">{ja ? "時間割をファイルに保存し、Safariなどのブラウザーで開いてください。次に「端末間で同期」からGoogleでログインします。" : "Save your timetable as a file, open it in your browser, then choose Sync across devices and sign in with Google."}</p>
          <a className="text-sm underline" href={(accountStatus?.configured ? location.origin : ACCOUNT_SITE) + "/?open=system-browser"} target="_blank" rel="noopener">{ja ? "ブラウザー版を開く" : "Open the web app"}</a>
        </div>}
        {!native && accountStatus?.configured && <div className="space-y-3 rounded-lg border p-3">
          {account ? <>
            <p className="break-all text-sm">{account.email}</p>
            {accountStatus.syncAvailable ? <div className="flex items-center justify-between gap-3">
              <label htmlFor="account-sync" className="text-sm font-medium">{ja ? "この端末の時間割を同期する" : "Sync the timetable on this device"}</label>
              <Switch id="account-sync" checked={accountEnabled} onCheckedChange={enabled => {
                sync.updateConfig({ accountId: account.id, enabled });
              }} />
            </div> : <p className="text-xs text-muted-foreground">{ja ? "現在、同期用の保存先に接続できません。" : "Sync storage is currently unavailable."}</p>}
            <p className="text-sm text-muted-foreground">{ja ? "同期をオンにすると、時間割をアカウントに保存します。別の端末でも同じアカウントでオンにすると、続きを編集できます。" : "Turn on sync to save your timetable to this account. Turn it on with the same account on another device to continue editing."}</p>
            {accountStatus.syncAvailable && <AccountRecoveryCopies key={account.id} accountId={account.id} latest={sync.serverVersion} />}
            {account.calendarLinked && <details className="rounded-md border p-2 text-sm">
              <summary className="cursor-pointer">{ja ? "連携済みのカレンダー" : "Connected calendar"}</summary>
              <Button size="sm" variant="outline" disabled={busy} className="mt-2" onClick={async () => {
                setBusy(true);
                try { await disconnectGoogleService(account.id, "calendar"); }
                catch (err) { toast.error(err instanceof Error ? err.message : "カレンダーの連携を解除できませんでした。"); }
                finally { setBusy(false); }
              }}>{ja ? "この端末のカレンダー連携を解除" : "Disconnect Calendar on this device"}</Button>
            </details>}
            <Button size="sm" variant="ghost" onClick={logout}>{ja ? "この端末からログアウト" : "Sign out on this device"}</Button>
          </> : <>
            <p className="text-sm">{ja ? "パソコンやタブレットで同じ時間割を開けます。Googleでログインしたあと、使いたい端末で同期をオンにしてください。" : "Open the same timetable on your computer or tablet. Sign in with Google, then turn on sync on each device you want to use."}</p>
            <Button onClick={signInAccount}>{ja ? "Googleでログイン" : "Sign in with Google"}</Button>
          </>}
        </div>}
        {!native && !accountStatus?.configured && <div className="space-y-2">
          <p role="status" className="text-sm text-muted-foreground">{isRestoringLogin
            ? (ja ? "接続を確認中…" : "Checking the connection…")
            : (ja ? "アカウント同期に接続できません。端末に保存した時間割は引き続き使えます。" : "Account sync is unavailable. Your locally saved timetable is still accessible.")}</p>
          {(!accountStatus || managed) && !isRestoringLogin && <Button variant="outline" size="sm" onClick={() => window.dispatchEvent(new Event("timetable:google-services"))}>{ja ? "接続を再確認" : "Check connection again"}</Button>}
        </div>}
        {showLegacySettings && <details className="rounded-lg border p-3" open={legacyEnabled || undefined}>
          <summary className="cursor-pointer text-sm font-medium">自宅サーバーを手動で設定</summary>
          <div className="mt-3 space-y-3">
        <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          一人が自分の端末を連動させるための設定です。同じサーバーとトークンを他の人へ渡すと、時間割とGoogle接続も共有されます。ゲスト全員に共通のトークンを配布しないでください。
        </p>
        <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <div><div className="text-sm font-medium">自動同期</div><p className="text-xs text-muted-foreground">編集後と通信の復帰時に確認します。双方に変更があれば選択を待ちます。</p></div>
          <Switch aria-label="自動同期" checked={legacyEnabled} onCheckedChange={enabled => {
            if (enabled && !saveFields()) return;
            sync.updateConfig({ enabled });
          }} />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="sync-server-url" className="text-sm font-medium">サーバURL</label>
          <Input id="sync-server-url" value={serverUrl} onChange={e => setServerUrl(e.target.value)} placeholder="空欄なら、このアプリと同じ場所" autoCapitalize="none" autoCorrect="off" />
          <p className="text-xs text-muted-foreground">サーバのURLでアプリを開いている場合は空欄のまま使えます。</p>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="sync-token" className="text-sm font-medium">同期トークン</label>
          <div className="flex gap-2"><Input id="sync-token" type={showToken ? "text" : "password"} value={token} onChange={e => setToken(e.target.value)} autoCapitalize="none" autoCorrect="off" autoComplete="off" />
            <Button size="sm" variant="outline" onClick={() => setShowToken(v => !v)}>{showToken ? "隠す" : "表示"}</Button></div>
          <p className="text-xs text-muted-foreground">配布版では、サーバー管理者が設定した自分専用のトークンを入力してください。</p>
          {import.meta.env.DEV && <Button variant="outline" size="sm" onClick={autoConfigure} disabled={busy}><Wand2 className="mr-1 h-4 w-4" />開発用localhostから自動設定</Button>}
        </div>
        <Button onClick={diagnose} disabled={busy}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}設定を保存して接続確認</Button>
          </div>
        </details>}
        {(sync.config.enabled || sync.state !== "idle") && <div className="rounded-lg border bg-muted/30 p-3 space-y-2" role="status" aria-live="polite">
          <div className="font-medium text-sm">{stateLabel[sync.state][ja ? 0 : 1]}</div>
          {(!managed || legacyEnabled) && <dl className="grid grid-cols-2 gap-1 text-xs">
            <dt>サーバへの到達</dt><dd>{sync.reachable === null ? "未確認" : sync.reachable ? "到達できました" : "到達できません"}</dd>
            <dt>{sync.config.accountId ? "アカウントの認証" : "トークンの認証"}</dt><dd>{sync.authenticated === null ? "未確認" : sync.authenticated ? "確認できました" : "再接続が必要です"}</dd>
            <dt>未送信の変更</dt><dd>{sync.hasPending ? "あり" : "なし"}</dd>
            {sync.hasPending && <><dt>送信待ちデータの端末保管</dt><dd>{sync.localPersisted ? "保管済み" : "保管できていません。ファイル保存してください"}</dd></>}
            {sync.lastSyncedAt && <><dt>最後の反映確認</dt><dd>{new Date(sync.lastSyncedAt).toLocaleString()}</dd></>}
          </dl>}
          {managed && !legacyEnabled && sync.lastSyncedAt && <p className="text-xs">{ja ? "最終同期" : "Last synced"}　{new Date(sync.lastSyncedAt).toLocaleString()}</p>}
          {(!managed || legacyEnabled || sync.hasPending || sync.state === "error" || sync.state === "offline") && <p className="text-xs">{sync.message}</p>}
          {!sync.config.accountId && sync.authenticated === false && <p className="text-xs">サーバのトークンを入力し直して「接続確認」を押してください。</p>}
          {!sync.config.accountId && sync.reachable === false && <p className="text-xs">サーバの電源・起動、URL、両端末のTailscale接続を確認してください。端末内の内容は削除されません。</p>}
          {currentSnapshot && (sync.state === "error" || sync.state === "offline") &&
            <Button size="sm" variant="outline" onClick={() => {
              try { downloadTimetableFile(currentSnapshot); } catch { toast.error("ファイルを書き出せませんでした。ブラウザーの保存設定を確認してください。"); }
            }}>この端末の時間割をファイル保存</Button>}
          {(!managed || legacyEnabled || sync.state === "error" || sync.state === "offline") && <Button size="sm" variant="outline" disabled={busy || networkBusy} onClick={() => void sync.retryNow()}>{ja ? "再試行" : "Retry"}</Button>}
        </div>}
        {sync.conflict && <div className="rounded-lg border border-amber-400 p-3 space-y-2">
          <p className="text-sm font-medium">双方に異なる内容があります</p>
          <p className="text-xs">この端末とサーバのコピーを保管してから選択を反映します。自動では上書きしません。</p>
          <p className="text-xs">この端末: {sync.conflict.local.meta.title} ／ {sync.conflict.local.meta.updatedAt}</p>
          <p className="text-xs">サーバ: {sync.conflict.remote ? `${sync.conflict.remote.device ?? "他端末"} ／ ${sync.conflict.remote.updatedAt}` : "データなし"}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={networkBusy} onClick={() => void sync.resolveConflict("local")}>この端末の内容を使う</Button>
            <Button size="sm" variant="outline" disabled={networkBusy || !sync.conflict.remote} onClick={() => void sync.resolveConflict("remote")}>サーバの内容を使う</Button>
          </div>
        </div>}
        {(sync.conflict || sync.hasRecoveryCopies) && <Button size="sm" variant="ghost" onClick={sync.downloadRecoveryCopies}>{ja ? "競合時の控えを保存" : "Save conflict recovery copies"}</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}
