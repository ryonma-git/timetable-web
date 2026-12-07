// SamplePickerDialog.tsx
// Design: Swiss Grid × Japanese Functional Design
// サンプルデータ選択ダイアログ（3種類のモードのデモデータを提供）
// 現在年度の架空サンプルを生成し、現在または次の学期を表示する

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { BookOpen, Music, FlaskConical, Loader2, RefreshCw, Languages } from "lucide-react";
import { toast } from "sonner";
import { useTimetable } from "@/contexts/TimetableContext";
import { createSyntheticSample, getSampleFiscalYear, type SampleKind } from "@/lib/sampleTimetable";
import { useLanguage } from "@/contexts/LanguageContext";
import type { TranslationKey } from "@/contexts/LanguageContext";

interface SampleDef {
  id: SampleKind;
  title: string;
  description: string;
  mode: string;
  modeLabel: string;
  modeColor: string;
  icon: React.ReactNode;
  details: string[];
}

function wf(t: (k: TranslationKey) => string, key: TranslationKey, vars: Record<string, string | number>): string {
  let s = t(key);
  for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

function getSamples(t: (k: TranslationKey) => string): SampleDef[] {
  return [
    {
      id: "homeroom",
      title: t("sample.homeroom.title"),
      description: t("sample.homeroom.desc"),
      mode: "homeroom",
      modeLabel: t("sample.modeHomeroom"),
      modeColor: "bg-amber-500/15 text-amber-600 border-amber-200",
      icon: <BookOpen size={20} className="text-amber-500" />,
      details: [
        t("sample.homeroom.d1"),
        t("sample.homeroom.d2"),
        t("sample.sharedDuration"),
        t("sample.sharedAutoJump"),
      ],
    },
    {
      id: "single",
      title: t("sample.single.title"),
      description: t("sample.single.desc"),
      mode: "single_subject",
      modeLabel: t("sample.modeSingle"),
      modeColor: "bg-blue-500/15 text-blue-600 border-blue-200",
      icon: <FlaskConical size={20} className="text-blue-500" />,
      details: [
        t("sample.single.d1"),
        t("sample.single.d2"),
        t("sample.sharedDuration"),
        t("sample.sharedAutoJump"),
      ],
    },
    {
      id: "multi",
      title: t("sample.multi.title"),
      description: t("sample.multi.desc"),
      mode: "multi_subject",
      modeLabel: t("sample.modeMulti"),
      modeColor: "bg-purple-500/15 text-purple-600 border-purple-200",
      icon: <Music size={20} className="text-purple-500" />,
      details: [
        t("sample.multi.d1"),
        t("sample.multi.d2"),
        t("sample.sharedDuration"),
        t("sample.sharedAutoJump"),
      ],
    },
    {
      id: "senka",
      title: t("sample.senka.title"),
      description: t("sample.senka.desc"),
      mode: "multi_subject",
      modeLabel: t("sample.modeMulti"),
      modeColor: "bg-indigo-500/15 text-indigo-600 border-indigo-200",
      icon: <Languages size={20} className="text-indigo-500" />,
      details: [
        t("sample.senka.d1"),
        t("sample.senka.d2"),
        t("sample.senka.d3"),
        t("sample.sharedAutoJump"),
      ],
    },
    {
      id: "ab_week",
      title: t("sample.abWeek.title"),
      description: t("sample.abWeek.desc"),
      mode: "single_subject",
      modeLabel: t("sample.modeSingle"),
      modeColor: "bg-green-500/15 text-green-600 border-green-200",
      icon: <RefreshCw size={20} className="text-green-500" />,
      details: [
        t("sample.abWeek.d1"),
        t("sample.single.d2"),
        t("sample.abWeek.d2"),
        t("sample.abWeek.d3"),
        t("sample.abWeek.d4"),
      ],
    },
  ];
}

interface Props {
  open: boolean;
  onClose: () => void;
}

export function SamplePickerDialog({ open, onClose }: Props) {
  const { loadTimetableFile } = useTimetable();
  const { t } = useLanguage();
  const [loading, setLoading] = useState<string | null>(null);
  const SAMPLES = getSamples(t);

  const handleLoad = async (sample: SampleDef) => {
    setLoading(sample.id);
    try {
      // No network fetch or operational data is needed to try the app.
      const file = createSyntheticSample(sample.id);
      await loadTimetableFile(file);

      toast.success(wf(t, "sample.toastDone", { title: sample.title }));
      onClose();
    } catch (err) {
      toast.error(wf(t, "sample.toastError", { msg: String(err) }));
    } finally {
      setLoading(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-lg max-h-[90vh] flex flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t("sample.dialogTitle")}</DialogTitle>
          <DialogDescription className="text-xs">
            {wf(t, "sample.dialogDesc", { y: getSampleFiscalYear() })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1 overflow-y-auto flex-1 min-h-0">
          {SAMPLES.map(sample => (
            <div
              key={sample.id}
              className="border border-border rounded-lg p-4 hover:border-primary/40 hover:bg-accent/30 transition-colors"
            >
              <div className="flex items-start gap-3">
                <div className="mt-0.5 shrink-0">{sample.icon}</div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap mb-1">
                    <h3 className="text-sm font-semibold">{sample.title}</h3>
                    <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${sample.modeColor}`}>
                      {sample.modeLabel}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mb-2">{sample.description}</p>
                  <ul className="space-y-0.5">
                    {sample.details.map((d, i) => (
                      <li key={i} className="text-[11px] text-muted-foreground flex items-start gap-1.5">
                        <span className="text-muted-foreground/40 mt-0.5 shrink-0">·</span>
                        {d}
                      </li>
                    ))}
                  </ul>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handleLoad(sample)}
                  disabled={loading !== null}
                  className="shrink-0 h-8 text-xs"
                >
                  {loading === sample.id ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    t("sample.load")
                  )}
                </Button>
              </div>
            </div>
          ))}
        </div>

        <div className="flex justify-end pt-1">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("sample.close")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
