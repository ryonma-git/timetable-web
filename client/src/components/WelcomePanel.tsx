import { FilePlus, FolderOpen, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/contexts/LanguageContext";
import { OfflineReadiness } from "@/components/OfflineReadiness";
import { InstallBanner } from "@/components/InstallBanner";
import { useGoogleDrive } from "@/contexts/GoogleDriveContext";
import { usesAccountSync } from "@/lib/googleAccount";

export function WelcomePanel({ onHelp }: { onHelp: () => void }) {
  const { language } = useLanguage();
  const { accountStatus } = useGoogleDrive();
  const ja = language === "ja";
  const act = (detail: string) => window.dispatchEvent(new CustomEvent("app:menu", { detail }));
  return <section className="flex-1 overflow-y-auto p-5 sm:p-10 flex items-start justify-center">
    <div className="w-full max-w-xl my-6 sm:my-12 space-y-6">
      <div className="space-y-3">
        <h2 className="text-2xl font-bold">{ja ? "時間割を、ここから。" : "Start your timetable here."}</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          {ja ? "授業の変更、時数の確認、印刷まで。まずは架空のサンプルで操作を試せます。ログインは不要です。" : "Edit lessons, check teaching hours and print your timetable. Try fictional sample data first. No sign-in required."}
        </p>
      </div>
      <div className="grid gap-3">
        <Button className="min-h-12 justify-start gap-3" onClick={() => act("file:samples")}><Play size={18} />{ja ? "サンプルで試す" : "Try a sample"}</Button>
        <Button variant="outline" className="min-h-12 justify-start gap-3" onClick={() => act("file:new")}><FilePlus size={18} />{ja ? "自分の時間割を作る" : "Create my timetable"}</Button>
        <Button variant="outline" className="min-h-12 justify-start gap-3" onClick={() => act("file:open")}><FolderOpen size={18} />{ja ? "保存したファイルを開く" : "Open a saved file"}</Button>
      </div>
      <div className="rounded-lg border p-4 space-y-2 text-sm">
        <p>{ja ? "編集内容はこのブラウザに自動保存されます。" : "Your edits are saved automatically in this browser."}</p>
        {usesAccountSync(accountStatus) && (
          <div>
            <Button variant="link" className="min-h-11 px-0" onClick={() => act("dialog:sync")}>
              {ja ? "別の端末の時間割を開く" : "Open my timetable from another device"}
            </Button>
            <p className="text-xs text-muted-foreground">{ja ? "元の端末で同期をオンにして、同じGoogleアカウントで開きます。" : "Turn on sync on the original device, then use the same Google account here."}</p>
          </div>
        )}
        <Button variant="link" className="h-auto p-0" onClick={onHelp}>{ja ? "使い方・データの保存について" : "Help and data storage"}</Button>
        <OfflineReadiness />
      </div>
      <InstallBanner />
    </div>
  </section>;
}
