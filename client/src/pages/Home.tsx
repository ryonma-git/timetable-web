// Design: Swiss Grid × Japanese Functional Design
// Main layout: 3-pane (sidebar | grid | inspector) with mobile hamburger menu

import { useEffect, useState, useCallback, useRef } from "react";
import { useTimetable } from "@/contexts/TimetableContext";
import { useGoogleDrive } from "@/contexts/GoogleDriveContext";
import { usesAccountSync } from "@/lib/googleAccount";
import { useLanguage } from "@/contexts/LanguageContext";
import { Sidebar } from "@/components/Sidebar";
import { WeekGrid } from "@/components/WeekGrid";
import { Inspector } from "@/components/Inspector";
import { StatsView, HistoryView, AuditView } from "@/components/StatsView";
import { TeachingPlanView } from "@/components/TeachingPlanView";
import { Button } from "@/components/ui/button";
import { Printer, Save, Menu, FileSpreadsheet, FileInput, MoreHorizontal, CalendarDays, Database, ChevronLeft, ChevronRight, HelpCircle } from "lucide-react";
import { SemesterTabs } from "@/components/SemesterTabs";
import { PrintPreviewDialog } from "@/components/PrintPreviewDialog";
import { AutoRestoreDialog } from "@/components/AutoRestoreDialog";
import { ExportDialog } from "@/components/ExportDialog";
import { PatchImportDialog } from "@/components/PatchImportDialog";
import { PeriodTimesDialog } from "@/components/PeriodTimesDialog";
import { HolidaySettingsDialog } from "@/components/HolidaySettingsDialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Drawer,
  DrawerContent,
} from "@/components/ui/drawer";
import { useSidebarStyle } from "@/hooks/useSidebarStyle";
import { PhoneMirror } from "@/components/PhoneMirror";
import { SyncIndicator } from "@/components/SyncIndicator";
import { WelcomePanel } from "@/components/WelcomePanel";
import { DataHelpDialog } from "@/components/DataHelpDialog";
import { LocalRecoveryDialog } from "@/components/LocalRecoveryDialog";

export default function Home() {
  const {
    activeTab, isLoaded, currentFile, currentSnapshot, isDirty, lastFileSavedAt, localSaveStatus, localSavedAt, localSaveConflict,
    allOps, activeSemesterIndex,
    saveFile, exportCSV, exportEffective, exportOverride,
    currentWeekMonday, navigateWeek, goToToday,
  } = useTimetable();

  // 週移動バー用のラベル（例 6/22 〜 6/26）
  const weekRangeLabel = (() => {
    const end = new Date(currentWeekMonday);
    end.setDate(end.getDate() + 4);
    return `${currentWeekMonday.getMonth() + 1}/${currentWeekMonday.getDate()} 〜 ${end.getMonth() + 1}/${end.getDate()}`;
  })();

  const { accountStatus, isLoggedIn, syncToDrive } = useGoogleDrive();
  const { t, language } = useLanguage();

  // A downloaded file copy, browser persistence and server sync are separate outcomes.
  // Register this once here; desktop/mobile sidebars must not upload the same save twice.
  const observedFileSave = useRef(lastFileSavedAt?.getTime() ?? null);
  useEffect(() => {
    const savedAt = lastFileSavedAt?.getTime() ?? null;
    const isNewDownload = savedAt !== null && savedAt !== observedFileSave.current;
    observedFileSave.current = savedAt;
    if (isNewDownload && accountStatus && !usesAccountSync(accountStatus) && isLoggedIn && isLoaded && currentSnapshot && !localSaveConflict) {
      void syncToDrive(currentSnapshot, allOps, activeSemesterIndex).catch(() => {
        // The Drive state exposes the error and its retry action in the sidebar.
      });
    }
  }, [lastFileSavedAt, accountStatus, isLoggedIn, isLoaded, currentSnapshot, allOps, activeSemesterIndex, syncToDrive, localSaveConflict]);

  const localSaveIncomplete = isLoaded && localSaveStatus !== "saved";
  const handleBeforeUnload = useCallback((e: BeforeUnloadEvent) => {
    if (!localSaveIncomplete) return;
    e.preventDefault();
    e.returnValue = ""; // Browsers provide their own wording; do not claim synced data is lost.
  }, [localSaveIncomplete]);

  useEffect(() => {
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [handleBeforeUnload]);

  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const { sidebarStyle } = useSidebarStyle();
  const [showPrintPreview, setShowPrintPreview] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [showExportGCal, setShowExportGCal] = useState(false);
  const [showPatchImport, setShowPatchImport] = useState(false);
  const [showPeriodTimes, setShowPeriodTimes] = useState(false);
  const [showHolidaySettings, setShowHolidaySettings] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showLocalRecovery, setShowLocalRecovery] = useState(false);

  // ネイティブ（Macラッパー）メニューからの操作を受け付けるブリッジ（Home管轄のダイアログ）
  useEffect(() => {
    const handler = (e: Event) => {
      switch ((e as CustomEvent<string>).detail) {
        case "dialog:print": setShowPrintPreview(true); break;
        case "dialog:export": setShowExportDialog(true); break;
        case "dialog:gcal": setShowExportGCal(true); break;
        case "dialog:patchImport": setShowPatchImport(true); break;
        case "dialog:periodTimes": setShowPeriodTimes(true); break;
      }
    };
    window.addEventListener("app:menu", handler);
    return () => window.removeEventListener("app:menu", handler);
  }, []);

  // Update page title
  useEffect(() => {
    const title = currentFile?.meta.title ?? t("home.titleFallback");
    document.title = localSaveIncomplete ? `● ${title}` : title;
  }, [currentFile, localSaveIncomplete, t]);

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <AutoRestoreDialog />
      <DataHelpDialog open={showHelp} onClose={() => setShowHelp(false)} onRecovery={() => { setShowHelp(false); setShowLocalRecovery(true); }} />
      <LocalRecoveryDialog open={showLocalRecovery} onClose={() => setShowLocalRecovery(false)} />

      <PrintPreviewDialog open={showPrintPreview} onClose={() => setShowPrintPreview(false)} />
      {/* エクスポートダイアログ：通常 or GCalタブ直接開き */}
      <ExportDialog
        open={showExportDialog || showExportGCal}
        onClose={() => { setShowExportDialog(false); setShowExportGCal(false); }}
        initialTab={showExportGCal ? "ics" : "excel"}
        exportCSV={exportCSV}
        exportEffective={exportEffective}
        exportOverride={exportOverride}
      />
      <PatchImportDialog open={showPatchImport} onClose={() => setShowPatchImport(false)} />
      <PeriodTimesDialog open={showPeriodTimes} onOpenChange={setShowPeriodTimes} />
      <HolidaySettingsDialog open={showHolidaySettings} onOpenChange={setShowHolidaySettings} />
      {/* Desktop sidebar: always visible */}
      <div className="hidden lg:block">
        <Sidebar />
      </div>

      {/* Mobile sidebar: bottom sheet (Drawer) or slide-left overlay */}
      {sidebarStyle === "bottom_sheet" ? (
        <Drawer
          open={mobileSidebarOpen}
          onOpenChange={setMobileSidebarOpen}
          direction="bottom"
        >
          <DrawerContent className="lg:hidden max-h-[85vh] bg-sidebar text-sidebar-foreground border-sidebar-border flex flex-col">
            <div className="overflow-y-auto overscroll-contain flex-1">
              <Sidebar onClose={() => setMobileSidebarOpen(false)} isBottomSheet registerGlobalActions={false} />
            </div>
          </DrawerContent>
        </Drawer>
      ) : (
        <>
          {mobileSidebarOpen && (
            <div
              className="fixed inset-0 bg-black/50 z-40 lg:hidden"
              onClick={() => setMobileSidebarOpen(false)}
            />
          )}
          <div className={`
            fixed inset-y-0 left-0 z-50 lg:hidden
            transition-transform duration-300 ease-in-out
            ${mobileSidebarOpen ? "translate-x-0" : "-translate-x-full"}
          `}>
            <Sidebar onClose={() => setMobileSidebarOpen(false)} registerGlobalActions={false} />
          </div>
        </>
      )}

      {/* Main content */}
      <main className="flex-1 flex flex-col overflow-hidden min-w-0">
        {/* Top bar */}
        <div className="flex items-center justify-between px-3 py-2 border-b border-border bg-background/95 backdrop-blur-sm shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {/* Hamburger button (mobile only) */}
            <button
              className="lg:hidden p-1.5 rounded hover:bg-muted transition-colors shrink-0"
              aria-label={language === "ja" ? "メニューを開く" : "Open menu"}
              onClick={() => setMobileSidebarOpen(true)}
            >
              <Menu size={18} />
            </button>

            <h1 className="text-sm font-bold text-foreground truncate">
              {currentFile?.meta.title ?? t("home.titleFallback")}
            </h1>
            {currentFile?.meta.school && (
              <span className="text-xs text-muted-foreground hidden sm:inline truncate">
                {currentFile.meta.school}
              </span>
            )}
            {currentFile?.meta.year && (
              <span className="text-xs bg-muted text-muted-foreground rounded px-1.5 py-0.5 shrink-0">
                {(() => {
                  const raw = currentFile.meta.year;
                  if (language === "ja") return raw;
                  const m = raw.match(/(\d{4})/);
                  return m ? `AY ${m[1]}` : raw;
                })()}
              </span>
            )}
            {isLoaded && (
              <span
                role="status"
                title={localSavedAt ? `${language === "ja" ? "この端末の保存時刻" : "Saved on this device"}: ${localSavedAt.toLocaleString()}` : undefined}
                className={`text-[11px] rounded px-1.5 py-0.5 border shrink-0 ${localSaveStatus === "error" || localSaveStatus === "conflict" ? "bg-red-50 text-red-700 border-red-200" : "text-muted-foreground border-border"}`}
              >
                {language === "ja"
                  ? localSaveStatus === "saved" ? "端末に保存済み" : localSaveStatus === "conflict" ? "保存の競合" : localSaveStatus === "error" ? "端末保存に失敗" : "端末に保存中…"
                  : localSaveStatus === "saved" ? "Saved on device" : localSaveStatus === "conflict" ? "Save conflict" : localSaveStatus === "error" ? "Device save failed" : "Saving on device…"}
              </span>
            )}
            {/* スマホ連動の状態（有効時のみ表示） */}
            {["localhost", "127.0.0.1"].includes(location.hostname) && <PhoneMirror />}
            <SyncIndicator />
          </div>
          <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0" onClick={() => setShowHelp(true)}
            aria-label={language === "ja" ? "使い方・データの保存" : "Help and data storage"}>
            <HelpCircle size={17} />
          </Button>
          {isLoaded && (
            <div className="flex items-center gap-1.5 shrink-0">
              {/* Save button: モバイルのみ表示 */}
              {isDirty && (
                <Button
                  variant="default"
                  size="sm"
                  onClick={saveFile}
                  className="h-7 gap-1.5 text-xs sm:hidden"
                >
                  <Save size={12} />
                  {language === "ja" ? "控えを保存" : "File copy"}
                </Button>
              )}
              {/* Desktop: individual buttons / Mobile: collapsed into "..." menu */}
              {activeTab === "grid" && (
                <>

                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowPatchImport(true)}
                    className="h-7 gap-1.5 text-xs print:hidden hidden sm:flex"
                    title={t("home.importTitle")}
                  >
                    <FileInput size={12} />
                    <span>{t("home.import")}</span>
                  </Button>
                  {/* エクスポート（メインボタン） */}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowExportDialog(true)}
                    className="h-7 gap-1.5 text-xs print:hidden hidden sm:flex"
                    title={t("home.exportTitle")}
                  >
                    <FileSpreadsheet size={12} />
                    <span>{t("home.export")}</span>
                  </Button>
                  {/* Googleカレンダー連携ボタン */}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowExportGCal(true)}
                    className="h-7 gap-1.5 text-xs print:hidden hidden sm:flex text-blue-600 border-blue-300 hover:bg-blue-50"
                    title={t("home.googleLinkTitle")}
                  >
                    <CalendarDays size={12} />
                    <span>{t("home.googleLink")}</span>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowPrintPreview(true)}
                    className="h-7 gap-1.5 text-xs print:hidden hidden sm:flex"
                  >
                    <Printer size={12} />
                    <span>{t("home.print")}</span>
                  </Button>
                  {/* モバイルのみ表示する「…」メニュー */}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 w-7 p-0 print:hidden sm:hidden"
                        title={t("home.moreActions")}
                      >
                        <MoreHorizontal size={14} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                      <DropdownMenuLabel className="text-xs">{t("home.exportMenu")}</DropdownMenuLabel>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => setShowExportDialog(true)} className="text-xs gap-2">
                        <FileSpreadsheet size={12} className="text-green-600" />
                        {t("home.exportMenuItem")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => setShowExportGCal(true)} className="text-xs gap-2">
                        <CalendarDays size={12} className="text-blue-500" />
                        {t("home.googleCalendarMenuItem")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={exportCSV} className="text-xs gap-2">
                        <Database size={12} />
                        {t("home.rawCsv")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => setShowPatchImport(true)} className="text-xs gap-2">
                        <FileInput size={12} />
                        {t("home.patchImport")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => setShowPrintPreview(true)} className="text-xs gap-2">
                        <Printer size={12} />
                        {t("home.printPreview")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </>
              )}
            </div>
          )}
        </div>
        {isLoaded && localSaveConflict && (
          <div role="alert" className="px-3 py-2 text-xs bg-amber-50 text-amber-950 border-b border-amber-200 space-y-2">
            <p>{language === "ja" ? "他のタブで変更が保存されました。上書きと自動同期を止めています。確認する前に、この画面の内容をファイルとして保存してください。" : "Another tab saved changes. Overwriting and automatic sync are paused. Save this screen to a file before reviewing the saved version."}</p>
            {localSaveStatus === "conflict" && <p>{language === "ja" ? "この画面の内容は復元用コピーにも保管しました。" : "This screen is also retained as a recovery copy."}</p>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={saveFile}>{language === "ja" ? "この画面をファイル保存" : "Save this screen to a file"}</Button>
              <Button size="sm" variant="outline" onClick={() => window.dispatchEvent(new Event("app:restoreLocal"))}>{language === "ja" ? "保存済みの内容を確認" : "Review the saved copy"}</Button>
              <Button size="sm" variant="ghost" onClick={() => setShowLocalRecovery(true)}>{language === "ja" ? "復元用コピー" : "Recovery copies"}</Button>
            </div>
          </div>
        )}
        {isLoaded && localSaveStatus === "error" && (
          <div role="alert" className="flex items-center justify-between gap-2 px-3 py-2 text-xs bg-red-50 text-red-700 border-b border-red-200">
            <span>{language === "ja" ? "この端末への自動保存に失敗しました。閉じる前にファイルの控えを保存してください。" : "Automatic device saving failed. Save a file copy before closing."}</span>
            <Button size="sm" variant="outline" className="shrink-0" onClick={saveFile}>{language === "ja" ? "ファイルとして保存" : "Save a file copy"}</Button>
          </div>
        )}
        {/* 週移動バー（モバイル専用・固定）。
            従来は週移動がサイドバー内にあり、iPhoneでは開いてスクロールしないと
            前週/次週へ飛べなかったため、時間割表示中は常に手が届く位置に置く。 */}
        {isLoaded && activeTab === "grid" && (
          <div className="lg:hidden flex items-center gap-1 px-2 py-1.5 border-b border-border bg-background/95 backdrop-blur-sm shrink-0">
            <Button
              variant="outline"
              size="sm"
              className="h-8 px-2 shrink-0"
              onClick={() => navigateWeek(-1)}
              aria-label="前の週"
            >
              <ChevronLeft size={16} />
            </Button>
            <button
              onClick={goToToday}
              className="flex-1 min-w-0 text-center px-2 py-1 rounded hover:bg-muted transition-colors"
              title={t("sidebar.thisWeek")}
            >
              <span className="text-sm font-medium tabular-nums">{weekRangeLabel}</span>
            </button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 px-2 shrink-0"
              onClick={() => navigateWeek(1)}
              aria-label="次の週"
            >
              <ChevronRight size={16} />
            </Button>
          </div>
        )}
        {/* Semester tabs */}
        {isLoaded && <SemesterTabs />}
        {/* Content area */}
        <div className="flex-1 flex overflow-hidden relative">
          {!isLoaded && <WelcomePanel onHelp={() => setShowHelp(true)} />}
          {isLoaded && activeTab === "grid" && (
            <>
              <WeekGrid />
              <Inspector />
            </>
          )}
          {isLoaded && activeTab === "stats" && <StatsView />}
          {isLoaded && activeTab === "history" && <HistoryView />}
          {isLoaded && activeTab === "audit" && <AuditView />}
          {isLoaded && activeTab === "teachingPlan" && <TeachingPlanView />}
        </div>
      </main>
    </div>
  );
}
