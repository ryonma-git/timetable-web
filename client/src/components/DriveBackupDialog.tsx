import { useCallback, useEffect, useRef, useState } from "react";
import { HardDrive, Loader2, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useGoogleDrive } from "@/contexts/GoogleDriveContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { useTimetable } from "@/contexts/TimetableContext";
import { ACCOUNT_SITE, disconnectGoogleService, inTimetableWebView, startGoogleAccountLogin, usesAccountSync } from "@/lib/googleAccount";
import { deleteDriveFile, downloadFromDrive, listRestorableDriveBackups, type RestorableDriveBackup } from "@/lib/googleDrive";
import { deserializeTimetableFile } from "@/lib/timetableFile";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function DriveBackupDialog({ open, onClose }: Props) {
  const { accountStatus, isLoggedIn, isRestoringLogin, login } = useGoogleDrive();
  const { language } = useLanguage();
  const ja = language === "ja";
  const account = accountStatus?.account;
  const connected = usesAccountSync(accountStatus) ? account?.driveLinked : isLoggedIn;
  const includeSnapshots = account?.driveAppDataLinked !== false;

  return <Dialog open={open} onOpenChange={v => !v && onClose()}>
    <DialogContent className="w-[95vw] max-w-lg max-h-[90dvh] overflow-y-auto">
      <DialogHeader><DialogTitle className="flex items-center gap-2">
        <HardDrive size={18} />{ja ? "Google ドライブのバックアップ" : "Google Drive backups"}
      </DialogTitle></DialogHeader>
      {inTimetableWebView() ? <div className="space-y-2 text-sm">
        <p>{ja ? "時間割をファイルに保存し、ブラウザー版で開いてバックアップしてください。" : "Save your timetable to a file and open it in the browser version to make a backup."}</p>
        <a className="underline" href={(accountStatus?.configured ? location.origin : ACCOUNT_SITE) + "/?open=system-browser"} target="_blank" rel="noopener">
          {ja ? "ブラウザー版を開く" : "Open the browser version"}
        </a>
      </div> : connected ? <BackupCopies key={(account?.id ?? "legacy") + includeSnapshots} includeSnapshots={includeSnapshots} /> : isRestoringLogin ? (
        <p role="status" className="text-sm">{ja ? "Google ドライブの接続を確認中…" : "Checking the connection to Google Drive…"}</p>
      ) : usesAccountSync(accountStatus) && !accountStatus?.configured ? (
        <p role="status" className="text-sm">{ja ? "Google ドライブに接続できません。通信環境を確認してページを再読み込みしてください。" : "Google Drive is unavailable. Check your connection and reload the page."}</p>
      ) : <div className="space-y-3">
        <p className="text-sm">{ja ? "Google ドライブに時間割の控えを保存したり、以前の控えを復元したりできます。" : "Save a copy of your timetable in Google Drive, or restore a previous backup."}</p>
        <Button onClick={accountStatus?.configured ? () => startGoogleAccountLogin("drive", "my-drive") : login}>{ja ? "Google ドライブを許可" : "Allow Google Drive access"}</Button>
      </div>}
    </DialogContent>
  </Dialog>;
}

type FileAction = { id: string; kind: "restore" | "delete" };
function BackupCopies({ includeSnapshots }: { includeSnapshots: boolean }) {
  const { accountStatus, backupToMyDrive, login, silentRestoreFailed } = useGoogleDrive();
  const { currentSnapshot, allOps, activeSemesterIndex, loadTimetableFile } = useTimetable();
  const { t, language } = useLanguage();
  const ja = language === "ja";
  const [files, setFiles] = useState<RestorableDriveBackup[]>([]);
  const [loading, setLoading] = useState(true);
  const [incomplete, setIncomplete] = useState(false);
  const [listError, setListError] = useState("");
  const [actionError, setActionError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<FileAction | null>(null);
  const mounted = useRef(false);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const generation = ++request.current;
    setLoading(true);
    setListError("");
    try {
      const result = await listRestorableDriveBackups(includeSnapshots);
      if (request.current !== generation) return;
      setFiles(result.files);
      setIncomplete(result.incomplete);
    } catch (e) {
      if (request.current !== generation) return;
      setFiles([]);
      setIncomplete(false);
      setListError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request.current === generation) setLoading(false);
    }
  }, [includeSnapshots]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => { mounted.current = false; request.current++; };
  }, [refresh]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    setActionError("");
    setConfirm(null);
    try {
      await action();
    } catch (e) {
      if (mounted.current) setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function saveCopy() {
    if (!currentSnapshot) return;
    void run(async () => {
      const result = await backupToMyDrive(currentSnapshot, allOps, activeSemesterIndex);
      if (!mounted.current) return;
      if (!result) throw new Error(t("toast.backupFailed"));
      setMessage(ja ? result.fileName + " を保存しました。" : "Saved " + result.fileName);
      await refresh();
    });
  }

  function actOnFile(file: RestorableDriveBackup, kind: FileAction["kind"]) {
    void run(async () => {
      if (kind === "delete") {
        await deleteDriveFile(file.id);
        if (!mounted.current) return;
        setFiles(prev => prev.filter(item => item.id !== file.id));
        setMessage(ja ? "バックアップを削除しました。" : "Backup deleted.");
        return;
      }
      const raw = await downloadFromDrive(file.id, file.source);
      if (!mounted.current) return;
      const { file: timetable, warnings } = deserializeTimetableFile(raw);
      await loadTimetableFile(timetable, file.name);
      warnings.forEach(w => toast.warning(w));
      setMessage(ja ? timetable.meta.title + " を復元しました。" : "Restored " + timetable.meta.title);
    });
  }

  const renderFile = (file: RestorableDriveBackup) => {
    const pending = confirm?.id === file.id ? confirm.kind : null;
    return <div key={file.id} className="space-y-2 rounded border px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="break-all text-sm font-medium">{file.source === "snapshot" ? (ja ? "以前の自動バックアップ" : "Previous automatic backup") : file.name}</p>
          <p className="text-xs text-muted-foreground">{new Date(file.modifiedTime).toLocaleString(ja ? "ja-JP" : "en", { dateStyle: "medium", timeStyle: "short" })}</p>
        </div>
        <Button variant="outline" size="sm" disabled={busy || loading} onClick={() => setConfirm({ id: file.id, kind: "restore" })}>
          <RotateCcw size={13} />{t("backup.restoreBtn")}
        </Button>
        <Button variant="ghost" size="icon" disabled={busy || loading} aria-label={t("backup.deleteTip") + " " + file.name}
          onClick={() => setConfirm({ id: file.id, kind: "delete" })}><Trash2 size={14} /></Button>
      </div>
      {pending && <div className="space-y-2 border-t pt-2">
        <p className="text-sm">{pending === "delete"
          ? (ja ? "このバックアップを Google ドライブから削除しますか？" : "Delete this backup from Google Drive?")
          : currentSnapshot ? t("backup.confirmRestore") : (ja ? "このバックアップを開きますか？" : "Open this backup?")}</p>
        <div className="flex gap-2">
          <Button size="sm" variant={pending === "delete" ? "destructive" : "default"} disabled={busy} onClick={() => actOnFile(file, pending)}>
            {pending === "delete" ? t("backup.deleteBtn") : t("backup.doRestore")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setConfirm(null)}>{t("backup.cancelBtn")}</Button>
        </div>
      </div>}
    </div>;
  };

  const account = accountStatus?.account;
  return <div className="space-y-4">
    <section className="space-y-2">
      <p className="text-sm">{ja ? "控えはマイドライブの「時間割管理」フォルダに保存されます。" : "Backups are saved to the 時間割管理 folder in My Drive."}</p>
      {account && <p className="break-all text-xs text-muted-foreground">{account.email}</p>}
      {currentSnapshot ? <Button disabled={busy} onClick={saveCopy}>{ja ? "今の時間割をバックアップ" : "Back up this timetable"}</Button>
        : <p className="text-xs text-muted-foreground">{ja ? "時間割を開くと、新しい控えを保存できます。" : "Open a timetable to save a new backup."}</p>}
      {busy && <p role="status" className="text-sm">{ja ? "処理中…" : "Working…"}</p>}
      {message && <p role="status" className="break-all text-sm">{message}</p>}
      {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
    </section>
    <section className="space-y-2 border-t pt-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">{ja ? "保存したバックアップ" : "Saved backups"}</h3>
        <Button size="sm" variant="ghost" disabled={busy || loading} onClick={() => { setConfirm(null); void refresh(); }}>
          <RefreshCw size={12} />{t("backup.refresh")}
        </Button>
      </div>
      {loading && <p role="status" className="flex items-center gap-2 text-sm"><Loader2 size={14} className="animate-spin" />{t("backup.loading")}</p>}
      {listError && <p role="alert" className="text-sm text-destructive">{listError}</p>}
      {silentRestoreFailed && <Button size="sm" variant="outline" disabled={busy} onClick={accountStatus?.configured ? () => startGoogleAccountLogin("drive", includeSnapshots ? undefined : "my-drive") : login}>{t("drive.relogin")}</Button>}
      {incomplete && <p role="alert" className="text-sm">{ja ? "一部の控えを取得できませんでした。「更新」でもう一度確認できます。" : "Some backups could not be loaded. Refresh to try again."}</p>}
      {!loading && !listError && !incomplete && files.length === 0 && <p className="text-sm text-muted-foreground">{t("backup.noFiles")}</p>}
      {files[0] && <>{renderFile(files[0])}
        {files.length > 1 && <details><summary className="cursor-pointer py-1 text-sm">
          {ja ? "以前のバックアップ（" + (files.length - 1) + "件）" : "Earlier backups (" + (files.length - 1) + ")"}
        </summary><div className="mt-1 space-y-2">{files.slice(1).map(renderFile)}</div></details>}
      </>}
      {!includeSnapshots && <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">{ja ? "旧版をお使いだった方" : "Used an earlier version?"}</summary>
        <p className="my-2 text-xs">{ja ? "旧版がアプリ専用領域に保存した控えも探せます。Google の許可画面が開きます。" : "Look for automatic backups in the app’s previous storage area. Google will ask for permission."}</p>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => startGoogleAccountLogin("drive")}>
          {ja ? "旧版のバックアップを探す" : "Find earlier backups"}
        </Button>
      </details>}
    </section>
    {account?.driveLinked && <button type="button" disabled={busy} className="text-xs text-muted-foreground underline"
      onClick={() => void run(() => disconnectGoogleService(account.id, "drive"))}>
      {ja ? "この端末のDrive連携を解除" : "Disconnect Drive on this device"}
    </button>}
  </div>;
}
