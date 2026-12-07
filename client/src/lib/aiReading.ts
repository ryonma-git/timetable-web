import {
  formatDate,
  getMondayOfWeek,
  normalizeClassName,
  type OverrideOp,
} from "./timetable";
import type { SemesterMeta } from "./timetableFile";
import { isValidScheduleDate } from "./timetableSettings";
import { overrideOpSchema } from "./timetableValidation";

export type ReadingMode = "timetable" | "period_times" | "schedule" | "patch";
export const weekDays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
type Grid = Record<string, Record<number, string>>;
type Times = Record<number, { start: string; end: string }>;
function entries(value: unknown): [string, unknown][] {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("表の形式を確認してください。");
  return Object.entries(value);
}
function dayKey(day: string) {
  const key = weekDays.find(k => k.toLowerCase() === day.toLowerCase());
  if (!key) throw new Error("曜日を確認してください: " + day);
  return key;
}
function periodKey(key: string) {
  if (!/^[1-6]$/.test(key))
    throw new Error("時限は1～6で指定してください: " + key);
  return Number(key);
}
export function readWeekdays(value: unknown, classes?: string[]): Grid {
  const out: Grid = {};
  for (const [day, slots] of entries(value)) {
    const key = dayKey(day);
    for (const [period, raw] of entries(slots)) {
      const p = periodKey(period);
      if (raw === null || raw === "") continue;
      if (typeof raw !== "string" || !raw.trim() || raw.length > 120)
        throw new Error("授業名を確認してください。");
      const label = classes?.length
        ? classes.find(
            item => normalizeClassName(item) === normalizeClassName(raw)
          )
        : raw.trim();
      if (!label)
        throw new Error("登録済みのクラス名を指定してください: " + raw);
      (out[key] ??= {})[p] = label;
    }
  }
  if (!Object.keys(out).length) throw new Error("読み取れた授業がありません。");
  return out;
}
export function weekReadingOps(
  grid: Grid,
  weekDate: string,
  homeroom?: string
): OverrideOp[] {
  if (!isValidScheduleDate(weekDate))
    throw new Error("反映する週の日付を指定してください。");
  const monday = getMondayOfWeek(new Date(weekDate + "T00:00:00"));
  return Object.entries(grid).flatMap(([day, slots]) => {
    const date = new Date(monday);
    date.setDate(date.getDate() + weekDays.indexOf(day));
    return Object.entries(slots).map(([period, label]) => ({
      op: "set_period_class",
      date: formatDate(date),
      period: Number(period),
      class: homeroom ?? label,
      ...(homeroom ? { subject: label } : {}),
    }));
  });
}
function readTimes(value: unknown) {
  const out: Times = {};
  for (const [period, raw] of entries(value)) {
    const p = periodKey(period);
    if (raw === null) continue;
    const { start, end } = Object.fromEntries(entries(raw));
    if (
      (start === "HH:MM" && end === "HH:MM") ||
      (start == null && end == null)
    )
      continue;
    const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (
      typeof start !== "string" ||
      typeof end !== "string" ||
      !clock.test(start) ||
      !clock.test(end) ||
      start >= end
    )
      throw new Error(period + "限の開始・終了時刻を確認してください。");
    out[p] = { start, end };
  }
  return out;
}
export function readPeriodTimes(raw: Record<string, unknown>) {
  const byDay: Record<string, Times> = {};
  const shared = readTimes(raw.shared ?? (raw.mode || raw.by_day ? {} : raw));
  const mode = raw.mode ?? (raw.by_day ? "by_day" : "shared");
  if (mode !== "shared" && mode !== "by_day")
    throw new Error("時程の形式を確認してください。");
  if (mode === "by_day")
    for (const [day, data] of entries(raw.by_day ?? {})) {
      const slots = readTimes(data);
      if (Object.keys(slots).length) byDay[dayKey(day).toLowerCase()] = slots;
    }
  if (!Object.keys(shared).length && !Object.keys(byDay).length)
    throw new Error("読み取れた時刻がありません。");
  return { shared, byDay };
}
export function mergePeriodReading(
  semester: Pick<SemesterMeta, "periodTimes" | "periodTimesByDay">,
  reading: ReturnType<typeof readPeriodTimes>
) {
  const byDay: Record<string, Times> = {};
  for (const [day, times] of Object.entries(semester.periodTimesByDay ?? {})) {
    const kept = Object.entries(times).filter(([p]) => !(p in reading.shared));
    if (kept.length)
      Object.assign(
        (byDay[day.toLowerCase()] ??= {}),
        Object.fromEntries(kept)
      );
  }
  for (const [day, times] of Object.entries(reading.byDay))
    Object.assign((byDay[day] ??= {}), times);
  return {
    periodTimes: { ...semester.periodTimes, ...reading.shared },
    periodTimesByDay: byDay,
  };
}

export function readingPrompt(
  mode: ReadingMode,
  semester: SemesterMeta,
  homeroom = false,
  rules = "",
  eventsOnly = true
) {
  const intro =
    "学校の資料を読み、資料に明記された内容のみJSONオブジェクトで返してください。不明な項目は省略し、例の値を転記しないでください。";
  const classes = (semester.classList ?? []).join("、");
  if (mode === "period_times")
    return (
      intro +
      ' 時程を {"mode":"shared","shared":{"1":{"start":"08:45","end":"09:30"}}} の形式で返します。時刻はHH:MM。曜日別はmodeをby_dayにし、by_dayの下にMon等の曜日→時限→start/endを入れます。'
    );
  if (mode === "timetable")
    return (
      intro +
      ' 週間時間割を {"weekdays":{"Mon":{"1":"授業名"}}} の形で返します。曜日はMon,Tue,Wed,Thu,Fri,Sat,Sun、時限は1～6。' +
      (homeroom
        ? "授業名は資料の教科名。"
        : "授業名は登録されたクラス名。利用可能なクラスは " + classes)
    );
  const dates =
    " 対象期間 " +
    semester.startDate +
    "～" +
    semester.endDate +
    "。日付はYYYY-MM-DD。";
  if (mode === "patch")
    return (
      intro +
      dates +
      ' 特別時間割の変更を {"format":"timetable-patch/v1","mode":"partial","ops":[]} で返します。opsはdate,opと必要な項目だけ。授業指定はset_period_class (period,class,任意subject)、明示的な休講はclear_period_class (period,clear_all_classes:true)、備考はset_day_reason (reason)かset_period_reason (period,reason)。登録クラス: ' +
      classes
    );
  return (
    intro +
    dates +
    ' 年間予定の各行を {"events":[{"date":"YYYY-MM-DD","title":"行事名","category":"event"}],"ops":[]} の形式で列挙。categoryはceremony,event,work,student,holiday,other。' +
    (eventsOnly || !rules.trim()
      ? " opsは空配列。"
      : " 明示したルールに合う行事のみopsに追加。opはclear_period_class,set_period_reason,set_day_reason。date必須。休講はclear_all_classes:trueまたはtarget_class。終日ならperiod省略、他は1～6の数値。ルール: " +
        rules)
  );
}

export function checkScheduleOp(op: unknown): OverrideOp {
  const parsed = overrideOpSchema.safeParse(op);
  if (
    !parsed.success ||
    !["clear_period_class", "set_period_reason", "set_day_reason"].includes(
      parsed.data.op
    )
  )
    throw new Error("行事に伴う授業変更の種類・日付・時限を確認してください。");
  return parsed.data as OverrideOp;
}
