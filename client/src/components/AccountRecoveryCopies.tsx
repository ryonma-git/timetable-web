import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { getAccountRevisionFile, listAccountRevisions, type AccountRevision } from "@/lib/timetableSync";
import { downloadTimetableFile } from "@/lib/timetableFile";
import { useLanguage } from "@/contexts/LanguageContext";

export function AccountRecoveryCopies({ accountId, latest }: { accountId: string; latest: number }) {
  const ja = useLanguage().language === "ja";
  const [expanded, setExpanded] = useState(false);
  const [revisions, setRevisions] = useState<AccountRevision[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [downloading, setDownloading] = useState<number | null>(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!expanded) return;
    let current = true;
    setRevisions(null); setError("");
    listAccountRevisions(accountId).then(list => { if (current) setRevisions(list); })
      .catch(err => { if (current) setError(err instanceof Error ? err.message : "控えの一覧を取得できませんでした。"); });
    return () => { current = false; };
  }, [accountId, expanded, latest, retry]);

  const download = async (version: number) => {
    setDownloading(version); setError("");
    try {
      const file = await getAccountRevisionFile(accountId, version);
      if (mounted.current) downloadTimetableFile(file, `${file.meta.title}_第${version}版.timetable`);
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "控えを保存できませんでした。");
    } finally { if (mounted.current) setDownloading(null); }
  };
  return <details className="rounded-md border p-2 text-sm" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">{ja ? "同期した時間割の履歴" : "Synced timetable history"}</summary>
    {expanded && <div className="mt-2 space-y-2">
      <p className="text-xs text-muted-foreground">{ja ? "直近30版から選んでファイルに保存できます。「ファイルを開く」で内容を確認してください。" : "Download a copy of one of the 30 latest versions. Choose Open file to view it."}</p>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {!revisions && !error && <p role="status" className="text-xs">{ja ? "履歴を読み込み中…" : "Loading history…"}</p>}
      {revisions?.length === 0 && <p className="text-xs">{ja ? "このアカウントにはまだ履歴がありません。" : "This account has no synced versions yet."}</p>}
      {revisions && revisions.length > 0 && <ul className="max-h-52 overflow-y-auto divide-y">
        {revisions.map(item => <li key={item.version} className="flex items-center justify-between gap-2 py-2">
          <span className="text-xs">{ja ? `第${item.version}版` : `Version ${item.version}`}　{new Date(item.savedAt || item.updatedAt).toLocaleString()}
            {item.device && <span className="block text-muted-foreground">{item.device}</span>}
          </span>
          <Button size="sm" variant="outline" disabled={downloading !== null} aria-label={ja ? `第${item.version}版をファイル保存` : `Download version ${item.version}`} onClick={() => void download(item.version)}>
            {downloading === item.version ? (ja ? "取得中…" : "Downloading…") : (ja ? "ファイル保存" : "Download")}
          </Button>
        </li>)}
      </ul>}
      {error && <Button size="sm" variant="outline" onClick={() => setRetry(n => n + 1)}>一覧を更新</Button>}
    </div>}
  </details>;
}
