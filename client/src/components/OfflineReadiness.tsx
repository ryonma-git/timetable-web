import { useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";

type OfflineStatus = "ready" | "update-available" | "error" | "preparing";
function currentStatus(): OfflineStatus {
  return (window as Window & { timetableOfflineStatus?: OfflineStatus }).timetableOfflineStatus ?? "preparing";
}
export function OfflineReadiness() {
  const { language } = useLanguage();
  const [status, setStatus] = useState(currentStatus);
  useEffect(() => {
    const update = () => setStatus(currentStatus());
    window.addEventListener("timetable-offline-status", update);
    update();
    return () => window.removeEventListener("timetable-offline-status", update);
  }, []);
  const labels = language === "ja" ? {
    ready: "基本画面のオフライン準備が完了しました。",
    "update-available": "更新の準備ができました。作業を保存し、このアプリの全タブを閉じ、少し待って開き直すと更新されます。",
    error: "オフライン準備が完了していません。接続を確認して開き直してください。",
    preparing: "オフラインで使うための準備を確認中です。初回は接続したままお待ちください。",
  } : {
    ready: "The basic app is ready for offline use.",
    "update-available": "An update is ready. Save your work, close all tabs of this app, wait briefly, then reopen it.",
    error: "Offline preparation is incomplete. Check your connection and reopen the app.",
    preparing: "Checking offline preparation. Stay connected during the first visit.",
  };
  return <p role="status" className={`text-xs leading-relaxed ${status === "error" ? "text-amber-700" : "text-muted-foreground"}`}>{labels[status]}</p>;
}
