// Design: Swiss Grid × Japanese Functional Design
// Auto-restore dialog: shown on app startup when localStorage has saved data

import { useEffect, useState } from "react";
import { useTimetable } from "@/contexts/TimetableContext";
import { useSync } from "@/contexts/SyncContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { deserializeTimetableFile } from "@/lib/timetableFile";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { RotateCcw, X } from "lucide-react";
import { toast } from "sonner";

const LS_KEY = "timetable_autosave";
const LS_META_KEY = "timetable_autosave_meta";

interface SavedMeta {
  title: string;
  savedAt: string;
  filename: string;
}

function readSavedMeta(): SavedMeta | null {
  const raw = localStorage.getItem(LS_KEY);
  if (!raw) return null;

  // The data and its display metadata are two separate localStorage writes.
  // A missing or malformed metadata entry must not hide a recoverable snapshot.
  let stored: Partial<SavedMeta> = {};
  let fileMeta: { title?: string; updatedAt?: string } = {};
  try { stored = JSON.parse(localStorage.getItem(LS_META_KEY) ?? "null") ?? {}; } catch { /* use file metadata */ }
  try { fileMeta = JSON.parse(raw)?.meta ?? {}; } catch { /* restore will report the parse error */ }
  return {
    title: stored.title || fileMeta.title || "(unknown)",
    savedAt: stored.savedAt || fileMeta.updatedAt || "",
    filename: stored.filename || "",
  };
}

export function AutoRestoreDialog() {
  const { isLoaded, loadTimetableFile } = useTimetable();
  const { language, t } = useLanguage();
  const sync = useSync();
  const { config: syncConfig, state: syncState, conflict } = sync;
  const [open, setOpen] = useState(false);
  const [meta, setMeta] = useState<SavedMeta | null>(null);

  useEffect(() => {
    if (!conflict) return;
    setOpen(true);
  }, [!!conflict, conflict?.remote?.version]);

  useEffect(() => {
    if (conflict) setMeta({ title: conflict.local.meta.title, savedAt: conflict.local.meta.updatedAt, filename: "" });
  }, [conflict]);

  useEffect(() => {
    // Only show if no data is currently loaded
    if (isLoaded) return;
    // SyncContext compares local and remote content before applying a pull.
    if (syncConfig.enabled && (syncState === "idle" || syncState === "checking" || syncState === "pulling")) return;

    try {
      const saved = readSavedMeta();
      if (saved) { setMeta(saved); setOpen(true); }
    } catch {
      // Invalid data - ignore
    }
  }, [isLoaded, syncConfig.enabled, syncState]);

  useEffect(() => {
    const showManualRestore = () => {
      try {
        const saved = readSavedMeta();
        if (!saved) { toast.error(t("autoRestore.noSnapshot")); return; }
        setMeta(saved);
        setOpen(true);
      } catch (e) {
        toast.error(`${t("autoRestore.failed")}: ${String(e)}`);
      }
    };
    window.addEventListener("app:restoreLocal", showManualRestore);
    return () => window.removeEventListener("app:restoreLocal", showManualRestore);
  }, [t]);

  const handleRestore = async () => {
    try {
      if (conflict) {
        if (await sync.resolveConflict("local")) setOpen(false);
        return;
      }
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) throw new Error(t("autoRestore.noSnapshot"));
      const result = deserializeTimetableFile(raw);
      if (syncConfig.enabled) await sync.restoreLocal(result.file, meta?.filename);
      else await loadTimetableFile(result.file, meta?.filename);
      setOpen(false);
    } catch (e) {
      console.error("Restore failed:", e);
      toast.error(`${t("autoRestore.failed")}: ${String(e)}`);
    }
  };

  const handleDiscard = async () => {
    if (conflict) {
      if (await sync.resolveConflict("remote")) setOpen(false);
      return;
    }
    if (syncConfig.enabled) { setOpen(false); return; }
    localStorage.removeItem(LS_KEY);
    localStorage.removeItem(LS_META_KEY);
    setOpen(false);
  };

  if (!meta) return null;

  const savedAt = (() => {
    try {
      const d = new Date(meta.savedAt);
      if (Number.isNaN(d.getTime())) return meta.savedAt || "—";
      return d.toLocaleString(language === "ja" ? "ja-JP" : "en-US", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return meta.savedAt || "—";
    }
  })();

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RotateCcw size={18} className="text-primary" />
            {conflict ? "この端末とサーバの内容が異なります" : t("autoRestore.title")}
          </DialogTitle>
          <DialogDescription className="pt-2 space-y-1 text-sm">
            {conflict ? "双方のコピーを端末に保管してから、選んだ内容を反映します。自動では上書きしません。" : isLoaded
              ? syncConfig.enabled ? t("autoRestore.replaceAndSyncWarning") : t("autoRestore.replaceWarning")
              : syncConfig.enabled ? t("autoRestore.syncChoiceWarning") : t("autoRestore.description")}
          </DialogDescription>
          <div className="mt-3 bg-muted rounded-lg px-4 py-3 text-sm space-y-1">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("autoRestore.fileName")}</span>
              <span className="font-medium text-foreground">{meta.title}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("autoRestore.lastSaved")}</span>
              <span className="font-medium text-foreground">{savedAt}</span>
            </div>
          </div>
          {conflict && <div className="rounded-lg border p-3 text-sm">
            <div>サーバ: {conflict.remote?.payload.meta.title ?? "データなし"}</div>
            {conflict.remote && <div className="text-xs text-muted-foreground">{conflict.remote.device ?? "他端末"} ／ {conflict.remote.updatedAt}</div>}
            <p className="text-xs mt-2">{sync.message}</p>
            {!sync.localPersisted && <p className="text-xs text-destructive">コピーを端末に保管できていません。先に書き出してください。</p>}
            <Button variant="link" size="sm" onClick={sync.downloadRecoveryCopies}>双方のコピーを書き出す</Button>
          </div>}
        </DialogHeader>
        <DialogFooter className="flex-col sm:flex-row gap-2 mt-2">
          <Button variant="outline" size="sm" className="gap-1.5"
            disabled={!!conflict && (!conflict.remote || ["checking", "pushing", "pulling"].includes(syncState))}
            onClick={conflict ? handleDiscard : isLoaded ? () => setOpen(false) : handleDiscard}>
            <X size={14} />
            {conflict ? "サーバの内容を使う" : isLoaded || syncConfig.enabled ? t("autoRestore.cancel") : t("autoRestore.discard")}
          </Button>
          <Button
            size="sm"
            className="gap-1.5"
            onClick={handleRestore}
            disabled={["checking", "pushing", "pulling"].includes(syncState)}
          >
            <RotateCcw size={14} />
            {conflict ? "この端末の内容を使う" : t("autoRestore.restore")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
