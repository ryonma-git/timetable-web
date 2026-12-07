import { useLanguage } from "@/contexts/LanguageContext";
import {
  readWeekdays,
  readPeriodTimes,
  type ReadingMode,
} from "@/lib/aiReading";
import { WEEKDAY_JP } from "@/lib/timetable";

export function ReadingPreview({
  mode,
  json,
  eventsOnly = false,
}: {
  mode: ReadingMode;
  json: string;
  eventsOnly?: boolean;
}) {
  const { language } = useLanguage();
  const ja = language === "ja";
  if (!json.trim()) return null;
  let rows: string[][] = [];
  const day = (k: string) => (ja ? (WEEKDAY_JP[k] ?? k) : k);
  const period = (p: string) => (ja ? p + "限" : "Period " + p);
  try {
    const data = JSON.parse(json);
    if (mode === "timetable") {
      rows = Object.entries(readWeekdays(data.weekdays)).flatMap(([d, slots]) =>
        Object.entries(slots).map(([p, v]) => [day(d), period(p), v])
      );
    } else if (mode === "period_times") {
      const { shared, byDay } = readPeriodTimes(data);
      rows = Object.entries({
        [ja ? "共通" : "All"]: shared,
        ...byDay,
      }).flatMap(([d, slots]) =>
        Object.entries(slots).map(([p, v]) => [
          day(d[0].toUpperCase() + d.slice(1)),
          period(p),
          v.start + " – " + v.end,
        ])
      );
    } else {
      if (Array.isArray(data.events))
        rows = data.events
          .filter((e: any) => e?.date !== "YYYY-MM-DD")
          .map((e: any) => [e?.date, e?.title]);
      const ops = Array.isArray(data) ? data : data.ops;
      if (!eventsOnly && Array.isArray(ops)) {
        const names: Record<string, string> = {
          set_day_reason: ja ? "日の備考" : "Day note",
          set_period_reason: ja ? "コマの備考" : "Period note",
          clear_period_class: ja ? "休講" : "Cancel class",
          set_period_class: ja ? "授業変更" : "Change class",
        };
        rows.push(
          ...ops
            .filter(o => o?.date !== "YYYY-MM-DD")
            .map(o => [
              o?.date,
              o?.period ? period(String(o.period)) : ja ? "終日" : "All day",
              names[o?.op] || o?.op,
              [o?.class, o?.target_class, o?.subject, o?.reason]
                .filter(s => typeof s === "string")
                .join(" "),
            ])
        );
      }
    }
  } catch {
    return (
      <p className="text-xs text-destructive" role="status">
        {ja
          ? "読み取り結果の形式を確認してください。"
          : "Check the format of the result."}
      </p>
    );
  }
  return (
    <div className="my-2">
      <p className="mb-1 text-sm font-medium">
        {ja ? "読み取り結果" : "Review results"} · {rows.length}
        {ja ? "件" : " entries"}
      </p>
      <div className="max-h-52 overflow-auto rounded border">
        <table className="w-full text-left text-xs">
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className="border-b last:border-0">
                {row.map((v, j) => (
                  <td key={j} className="px-2 py-1">
                    {typeof v === "string" ? v : ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
