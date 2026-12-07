// サーバーに保持するGoogle連携の設定と、現在のブラウザの認証を区別する。
import { useCallback, useEffect, useRef, useState } from "react";
import { Link2, Loader2, RefreshCw, Unlink } from "lucide-react";
import { fetchDriveServerStatus, startDriveServerLink, unlinkDriveServer, type DriveServerStatus } from "@/lib/driveServerAuth";
import { reconnectDrive } from "@/lib/googleDrive";

export function DriveServerLinkRow() {
  const [status, setStatus] = useState<DriveServerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(async () => {
    const next = await fetchDriveServerStatus();
    if (mounted.current) setStatus(next);
    return next;
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mounted.current = false;
      if (pollTimer.current) clearTimeout(pollTimer.current);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const pollForLink = async (deadline: number, previousLink: string | null): Promise<void> => {
    if (!mounted.current) return;
    const next = await refresh();
    if (!mounted.current) return;
    if (next.linked && (!previousLink || next.linkedAt !== previousLink)) {
      const connected = await reconnectDrive();
      if (mounted.current) {
        setBusy(false);
        if (!connected) setError("Google連携の設定は保存されました。現在の端末から再接続できません。端末共有の接続許可を確認してください。");
      }
      return;
    }
    if (Date.now() >= deadline) {
      setBusy(false);
      setError("Google連携の完了を確認できませんでした。認証タブを確認して「状態を再確認」を押してください。");
      return;
    }
    pollTimer.current = setTimeout(() => { void pollForLink(deadline, previousLink); }, 2000);
  };

  const startLink = () => {
    const tab = window.open("", "_blank");
    const previousLink = status?.linked ? status.linkedAt ?? "existing" : null;
    setBusy(true); setError(null);
    void startDriveServerLink(tab).then(result => {
      if (!mounted.current) return;
      if (!result.ok) { setBusy(false); setError(result.error ?? "連携を開始できませんでした。"); }
      else void pollForLink(Date.now() + 60000, previousLink);
    });
  };

  if (!status || (!status.configured && !status.error)) return null;

  return (
    <div className="space-y-1 rounded-md border border-sidebar-border p-2 text-[11px]">
      <div className="flex items-center gap-1.5 text-sidebar-foreground/75">
        <Link2 size={12} />
        {status.linked ? "サーバーにGoogle連携の設定あり" : "サーバー経由のGoogle連携"}
      </div>
      {status.linked ? (
        <div className="flex flex-wrap items-center gap-3">
          <button disabled={busy} className="underline disabled:opacity-50" onClick={async () => {
            setBusy(true); setError(null);
            const ok = await reconnectDrive();
            if (mounted.current) {
              setBusy(false);
              if (!ok) setError("再接続できませんでした。端末共有の接続許可またはGoogleの再認証を確認してください。");
            }
          }}>この端末で再接続</button>
          <button disabled={busy} className="underline disabled:opacity-50" onClick={startLink}>Googleを再認証</button>
          <button disabled={busy} aria-label="サーバーのGoogle連携を解除" className="flex items-center gap-1 disabled:opacity-50" onClick={async () => {
            if (!window.confirm("このサーバーのGoogle連携を解除します。ほかの端末もサーバー経由の認証更新ができなくなります。続けますか？")) return;
            setBusy(true); setError(null);
            try { await unlinkDriveServer(); await refresh(); }
            catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : "解除できませんでした。"); }
            finally { if (mounted.current) setBusy(false); }
          }}><Unlink size={11} />解除</button>
        </div>
      ) : status.configured ? (
        <button disabled={busy} className="underline disabled:opacity-50" onClick={startLink}>Googleをサーバーに連携する</button>
      ) : null}
      {busy && <span className="flex items-center gap-1"><Loader2 size={11} className="animate-spin" />確認中…</span>}
      {(error || status.error) && <p role="alert" className="text-rose-400">{error || status.error}</p>}
      <button disabled={busy} className="flex items-center gap-1 underline disabled:opacity-50" onClick={async () => {
        setBusy(true); setError(null);
        await refresh();
        if (mounted.current) setBusy(false);
      }}><RefreshCw size={10} />状態を再確認</button>
    </div>
  );
}
