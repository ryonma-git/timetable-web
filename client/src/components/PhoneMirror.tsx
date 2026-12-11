import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Smartphone } from "lucide-react";
import { toast } from "sonner";
import { useTimetable } from "@/contexts/TimetableContext";
import { LOCAL_SNAPSHOT_KEY } from "@/lib/localAutosave";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const KEY = "timetable.phone.link.v1";
type Link = {salt: string; revoking?: boolean};
function readLink(): Link | null {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || "null");
    return typeof value?.salt === "string" && /^[\w-]{43}$/.test(value.salt) ? value : null;
  } catch { return null; }
}
async function request(action: "publish" | "pair" | "revoke", salt: string, raw?: string) {
  const response = await fetch("/api/local-phone", {
    method:"POST", cache:"no-store", redirect:"error",
    headers:{"Content-Type":"application/json","X-Timetable-Phone":"1"},
    body:JSON.stringify({action,salt,raw}),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}

export function PhoneMirror() {
  const { isLoaded, localSaveStatus, localSavedAt, localSaveConflict } = useTimetable();
  const [open,setOpen] = useState(false);
  const [link,setLink] = useState(readLink);
  const [code,setCode] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [saved,setSaved] = useState("");
  const [retry,setRetry] = useState(0);
  const sent = useRef<{salt:string;raw:string;date:string} | null>(null);
  const canSend = isLoaded && !localSaveConflict && localSaveStatus === "saved";
  const refresh = () => setRetry(n => n + 1);
  const store = (value: Link | null) => {
    try {
      if (value) localStorage.setItem(KEY, JSON.stringify(value));
      else localStorage.removeItem(KEY);
      setCode(""); setLink(value); setError(""); setSaved(""); sent.current = null;
    } catch { setError("ブラウザの空き容量と保存設定を確認してください。"); }
  };
  useEffect(() => {
    const onStorage = (e:StorageEvent) => {
      if (e.key === KEY || e.key === null) { setLink(readLink()); setCode(""); setSaved(""); setError(""); }
    };
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener("storage",onStorage);
    window.addEventListener("online",refresh);
    window.addEventListener("focus",refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("storage",onStorage);
      window.removeEventListener("online",refresh);
      window.removeEventListener("focus",refresh);
    };
  },[]);
  useEffect(() => {
    if (!link || (!link.revoking && !canSend)) return;
    let cancelled = false;
    const run = async () => {
      if (cancelled) return;
      const active = readLink();
      if (!active || active.salt !== link.salt || active.revoking !== link.revoking) return;
      if (active.revoking) {
        setBusy(true);
        await request("revoke", active.salt);
        if (readLink()?.salt === active.salt) store(null);
        return;
      }
      // Re-read the committed snapshot inside the cross-tab lock. An old queued
      // request must never replace a newer autosave or a conflict recovery copy.
      const raw = localStorage.getItem(LOCAL_SNAPSHOT_KEY);
      if (!raw) throw Error("missing");
      const date = new Date(Date.now() + 9 * 3600000).toISOString().slice(0,10);
      if (sent.current?.salt === active.salt && sent.current.raw === raw && sent.current.date === date) return;
      setBusy(true);
      const result = await request("publish",active.salt,raw);
      sent.current = {salt:active.salt,raw,date};
      if (readLink()?.salt === active.salt && !readLink()?.revoking) {
        setSaved(result.savedAt); setError("");
      }
    };
    const execute = () => navigator.locks ? navigator.locks.request(KEY,run) : run();
    void execute().catch(err => {
      if (cancelled) return;
      setError(err.message === "not_provisioned" ? "このMacに送信用の鍵がありません。"
        : link.revoking ? "解除が完了していません。接続を確認してください。"
        : "送信待ちです。接続が戻ると自動で再試行します。");
    }).finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  },[link,canSend,localSavedAt,retry]);
  useEffect(() => {
    if (!open || !link || link.revoking || !saved) return;
    let cancelled = false;
    void request("pair",link.salt).then(result => {
      if (!cancelled) setCode(result.code);
    }).catch(() => { if (!cancelled) setError("QRコードを表示できません。画面を開き直してください。"); });
    return () => { cancelled = true; };
  },[open,link,!!saved]);

  const label = !link ? "" : link.revoking ? "解除中" : error ? "送信待ち" : !canSend ? "停止中" : busy ? "送信中" : saved ? "送信済み" : "準備中";
  return <>
    <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs shrink-0 print:hidden" onClick={() => setOpen(true)}>
      <Smartphone size={14}/>iPhone
      {link && <span className={error || !canSend ? "text-amber-700" : "text-teal-700"}>{label}</span>}
    </Button>
    <Dialog open={open} onOpenChange={value => {setOpen(value); if (!value) setCode("");}}>
      <DialogContent className="sm:max-w-md max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>iPhoneで時間割を見る</DialogTitle>
          <DialogDescription>このブラウザの自動保存に合わせて、閲覧用の時間割を更新します。ダウンロード保存も今までどおり使えます。</DialogDescription>
        </DialogHeader>
        {!link ? <>
          <div className="rounded-lg border p-4 text-sm leading-relaxed space-y-2">
            <p>過去2週間から先8週間までの授業・クラス・時程・行事名をMacで暗号化し、最新の1件をサーバーに保存します。</p>
            <p>連携中は、別の時間割を開いて自動保存した場合も表示が切り替わります。iPhoneから元の時間割は変更できません。</p>
          </div>
          <Button disabled={!canSend} onClick={() => store({salt:btoa(String.fromCharCode(...Array.from(crypto.getRandomValues(new Uint8Array(32))))).replace(/\+/g,"-").replace(/\//g,"_").slice(0,43)})}>連携を開始してQRコードを表示</Button>
        </> : <>
          {code && !link.revoking && <div className="text-sm text-center">
            <p>アプリの「ライブ」で読み取るか、<br/>iPhoneのカメラで読み取ってSafariで開きます。</p>
            <div className="mx-auto w-fit p-3 bg-white"><QRCodeSVG value={"https://ryonma-timetable.vercel.app/phone.html#" + code} size={208} level="M" marginSize={4} /></div>
            <p>閲覧コード</p>
            <code dir="ltr" className="block select-all break-all rounded bg-slate-100 p-2 text-left font-mono text-sm">{code}</code>
            <p className="text-xs text-amber-800">このコードを受け取った人は時間割を閲覧できます。</p>
            <Button variant="link" size="sm" onClick={() => navigator.clipboard.writeText(code).then(() => toast.success("閲覧コードをコピーしました")).catch(() => toast.error("QRコードを読み取ってください"))}>閲覧コードをコピー</Button>
          </div>}
          <p role="status" className="text-sm text-muted-foreground">{label}{saved && !link.revoking && "　最終送信 " + new Date(saved).toLocaleString("ja-JP")}</p>
          <div className="flex items-center justify-between">
            {link.revoking ? <Button disabled={busy} onClick={refresh}>解除を再試行</Button> : <>
              <Button size="sm" variant="outline" disabled={!canSend || busy} onClick={() => {sent.current=null;refresh();}}>今すぐ送信</Button>
              <Button size="sm" variant="ghost" className="text-red-700" onClick={() => {
                if (confirm("送信を停止してサーバーの閲覧用データを削除し、このQRコードを無効にしますか？")) store({...link,revoking:true});
              }}>連携を解除</Button>
            </>}
          </div>
        </>}
        {!canSend && !link?.revoking && <p className="text-sm">{!isLoaded ? "先に時間割を開くか、自動保存から復元してください。" : "この端末への保存が完了すると送信できます。競合がある場合は先に解消してください。"}</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      </DialogContent>
    </Dialog>
  </>;
}
