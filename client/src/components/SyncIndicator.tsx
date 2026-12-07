import { useState } from "react";
import { CloudOff, Loader2, AlertTriangle, Check, Cloud } from "lucide-react";
import { useSync } from "@/contexts/SyncContext";
import { SyncSettingsDialog } from "@/components/SyncSettingsDialog";
export function SyncIndicator() {
  const sync = useSync();
  const [open, setOpen] = useState(false);
  if (!sync.config.enabled) return null;
  const busy = ["pulling", "pushing", "checking"].includes(sync.state);
  const bad = sync.state === "offline" || sync.state === "error";
  const conflict = !!sync.conflict;
  const confirmed = sync.state === "synced" && !sync.hasPending;
  const label = conflict ? "内容の選択" : busy ? "同期中" : bad ? "接続を確認" : sync.hasPending ? "送信待ち" : confirmed ? "反映済み" : "未確認";
  const cls = conflict || sync.hasPending ? "bg-amber-50 text-amber-800 border-amber-200" : busy ? "bg-sky-50 text-sky-700 border-sky-200" : bad ? "bg-rose-50 text-rose-700 border-rose-200" : confirmed ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-muted text-muted-foreground";
  const Icon = busy ? Loader2 : conflict ? AlertTriangle : bad ? CloudOff : confirmed ? Check : Cloud;
  const title = `端末間の同期: ${label}。${sync.message}`;
  return <><button onClick={() => setOpen(true)} title={title} aria-label={title} className={`flex items-center gap-1 text-xs rounded px-2 py-1 border shrink-0 ${cls}`}>
    <Icon size={12} className={busy ? "animate-spin" : ""} /><span>{label}</span>
  </button><SyncSettingsDialog open={open} onClose={() => setOpen(false)} /></>;
}
