import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/contexts/LanguageContext";
import { OfflineReadiness } from "@/components/OfflineReadiness";
import { useGoogleDrive } from "@/contexts/GoogleDriveContext";
import { usesAccountSync } from "@/lib/googleAccount";

export function DataHelpDialog({ open, onClose, onRecovery }: { open: boolean; onClose: () => void; onRecovery: () => void }) {
  const { language } = useLanguage();
  const { accountStatus } = useGoogleDrive();
  const managed = usesAccountSync(accountStatus);
  const ja = language === "ja";
  const sections = ja ? [
    ["基本の使い方", "サンプルで試す → 自分の時間割を作る → コマを選んで変更 → ファイルの控えを保存、の順で使えます。印刷・PDF・Excelは上部メニューから選べます。"],
    ["この端末への保存", "時間割、変更履歴、指導計画はこのブラウザに自動保存します。別ブラウザには引き継がれません。ブラウザのデータ削除や端末の故障に備え、.timetableファイルの控えを保存してください。共有端末では作業後にサイトの保存データを削除してください。"],
    ...(managed ? [["別の端末で続きを開く", "時間割がある端末で「端末間で同期」からGoogleにログインし、「この端末の時間割を同期する」をオンにします。もう一台でも同じアカウントで同期をオンにしてください。アプリのサーバーに直近30版を保存します。"]] : []),
    ["保存が競合したとき", "他のタブで変更が保存されたら、このタブからの上書きを止めます。この画面の内容をファイルに保存してから、保存済みの内容を確認してください。保存競合や終了時に残したコピーも下のボタンから確認できます。"],
    ["資料の読み取り", "時間割・時程表・行事予定の写真や文章から、確認用の候補を作れます。AppleとQwenは端末内で処理します。ブラウザ用Qwenでは初回にモデルを取得します。本人用OpenAIを選んだときは、選んだ資料と読み取り条件をOpenAIに送ります。"],
    ["Google ドライブに控えを残す", managed ? "「その他の保存方法」から「Google ドライブにバックアップ」を開きます。「今の時間割をバックアップ」を押すたびに、マイドライブの「時間割管理」フォルダに控えが1件増えます。以前の控えも同じ画面から復元できます。" : "Google Drive に保存した控えは連携したアカウントから復元できます。過去の控えは保存回数に応じて容量を使用します。"],
    ...(!managed ? [["自宅サーバーの手動設定", "自宅サーバーの共有トークンは、一人が自分の複数端末で使う設定です。同じサーバーとトークンを他の人へ渡すと、時間割とGoogle接続を共有します。ゲスト全員に共通のトークンを配布しないでください。"]] : []),
    ["通信・オフライン", "画面表示時にGoogleのフォントへ接続します。従来の配布先ではGoogleログイン用のスクリプトも読み込みます。サイトの配信サーバーには通常のアクセス情報が伝わります。初回の準備が済めば基本編集はオフラインでも使えます。Google連携や未取得の資料・フォントには通信が必要です。"],
    ["困ったとき", "保存エラーが出たら画面を閉じず、ファイルの控えを保存してください。問い合わせはアプリの配布元へ、操作手順と画面の状態をお知らせください。時間割ファイルを送る場合は個人情報や学校内部の情報を取り除いてください。"],
  ] : [
    ["Document reading", "Read timetable and event text or images, then review the proposed changes. Apple and Qwen process material on this device. Browser Qwen downloads its model on first use. Personal OpenAI sends the selected material and reading instructions to OpenAI."],
    ["Getting started", "Try a sample, create your timetable, select a lesson to edit, then save a file copy. Printing, PDF and Excel are available in the top menu."],
    ["Storage on this device", "Timetables, changes and lesson plans are saved in this browser. Keep a .timetable file copy in case browser data is cleared or your device fails. Clear site data after using a shared device."],
    ...(managed ? [["Continue on another device", "Open device sync on the device that has your timetable. Sign in with Google and turn on sync. Do the same on the other device using the same Google account. The app server keeps the latest 30 revisions."]] : []),
    ["Conflicting saves", "If another tab saves changes, this tab stops overwriting the shared copy. Save this screen to a file before reviewing the saved copy. Recovery copies are available below."],
    ["Keep a backup in Google Drive", managed ? "Open Google Drive backup under the other saving options. Each time you back up, a copy is added to the 時間割管理 folder in My Drive. Previous backups can be restored from the same screen." : "Restore your saved copies from the connected Google Drive account. Each backup uses Drive storage."],
    ...(!managed ? [["Manual home server setup", "Server sync is for one person using their own devices. Sharing a server and token also shares its timetable and Google connection. Do not give all guests the same token."]] : []),
    ["Network and offline use", "The page may connect to Google Fonts and the Google sign-in script. The hosting server receives ordinary access information. Basic editing works offline after initial preparation; Google services and assets not yet downloaded still need a connection."],
    ["Help", "If saving fails, keep the page open and download a file copy. Contact the person who distributed this app with the steps and screen state. Remove private school information before sharing a timetable file."],
  ];
  return <Dialog open={open} onOpenChange={value => !value && onClose()}>
    <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto">
      <DialogHeader><DialogTitle>{ja ? "使い方・データの保存" : "Help and data storage"}</DialogTitle>
        <DialogDescription>{ja ? "基本操作と保存先、外部連携の扱いを確認できます。" : "Review basic operations, storage and connected services."}</DialogDescription></DialogHeader>
      <div className="space-y-4 text-sm leading-relaxed">{sections.map(([title, body]) => <section key={title}>
        <h3 className="font-semibold mb-1">{title}</h3><p className="text-muted-foreground">{body}</p>
      </section>)}</div>
      <nav aria-label={ja ? "サイト案内" : "About the app"} className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-primary underline underline-offset-4">
        <a href={import.meta.env.BASE_URL + "about.html"} target="_blank" rel="noopener">{ja ? "アプリについて" : "About this app"}</a>
        <a href={import.meta.env.BASE_URL + "privacy.html"} target="_blank" rel="noopener">{ja ? "プライバシーポリシー" : "Privacy policy"}</a>
        <a href={import.meta.env.BASE_URL + "terms.html"} target="_blank" rel="noopener">{ja ? "利用規約" : "Terms of use"}</a>
      </nav>
      <Button variant="outline" onClick={onRecovery}>{ja ? "この端末の復元用コピーを確認" : "Review recovery copies on this device"}</Button>
      <OfflineReadiness />
    </DialogContent>
  </Dialog>;
}
