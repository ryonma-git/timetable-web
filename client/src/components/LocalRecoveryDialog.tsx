import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/contexts/LanguageContext";
import { listLocalRecoveryCopies, type LocalRecoveryCopy } from "@/lib/localAutosave";
import { downloadTimetableFile, deserializeTimetableFile } from "@/lib/timetableFile";
import { toast } from "sonner";

export function LocalRecoveryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { language } = useLanguage();
  const ja = language === "ja";
  const [copies, setCopies] = useState<LocalRecoveryCopy[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    try { setCopies(listLocalRecoveryCopies(localStorage)); setError(""); }
    catch { setError(ja ? "端末の保存データを読み取れません。" : "Cannot read device storage."); }
  }, [open, ja]);
  const download = (copy: LocalRecoveryCopy) => {
    try {
      const { file } = deserializeTimetableFile(copy.data);
      downloadTimetableFile(file, `復元用_${copy.savedAt.replace(/[:.]/g, "-")}.timetable`);
    } catch (e) { toast.error(String(e)); }
  };
  return <Dialog open={open} onOpenChange={value => !value && onClose()}>
    <DialogContent className="max-w-lg max-h-[85dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>{ja ? "この端末の復元用コピー" : "Device recovery copies"}</DialogTitle>
        <DialogDescription>{ja ? "保存の競合や画面を閉じるときに保管した内容です。必要なコピーをダウンロードし、「ファイルを開く」で確認できます。" : "Copies retained during save conflicts or when leaving a page. Download a copy and use Open file to review it."}</DialogDescription></DialogHeader>
      {error && <p role="alert" className="text-destructive text-sm">{error}</p>}
      {!error && !copies.length && <p className="text-sm">{ja ? "復元用コピーはありません。" : "No recovery copies."}</p>}
      {copies.map(copy => <div key={copy.key} className="rounded border p-3 space-y-2">
        <p className="text-sm font-medium break-words">{copy.title}</p>
        <p className="text-xs text-muted-foreground">{new Date(copy.savedAt).toLocaleString(ja ? "ja-JP" : "en-US")}</p>
        <Button size="sm" variant="outline" onClick={() => download(copy)}>{ja ? "このコピーをダウンロード" : "Download this copy"}</Button>
      </div>)}
    </DialogContent>
  </Dialog>;
}
