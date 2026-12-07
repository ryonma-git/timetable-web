import Holidays from "date-holidays";
import { createNewTimetableFile, generateBaseEntries, type GradeSubjectPlan, type SemesterData, type SemesterMeta, type TimetableFile } from "./timetableFile";
import { formatDate, type OverrideOp } from "./timetable";

export type SampleKind = "homeroom" | "single" | "multi" | "senka" | "ab_week";
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const HOMEROOM_SUBJECTS = ["国語", "算数", "理科", "社会", "道徳", "体育", "図工", "音楽", "外国語"];

export function getSampleFiscalYear(today = new Date()): number {
  return today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1;
}

function makeSchedule(kind: SampleKind, classes: string[], pattern = 0) {
  const schedule: Record<string, Record<number, string | null>> = {};
  const subjectSchedule: Record<string, Record<number, string | null>> = {};
  let cursor = 0;
  DAYS.forEach((day, dayIndex) => {
    schedule[day] = {};
    subjectSchedule[day] = {};
    for (let period = 1; period <= 6; period++) {
      const active = kind === "homeroom" || (kind === "ab_week"
        ? (pattern === 0 ? dayIndex % 2 === 0 && period <= 4 : dayIndex % 2 === 1)
        : period <= 4);
      const cls = active ? classes[cursor++ % classes.length] : null;
      schedule[day][period] = cls;
      subjectSchedule[day][period] = !cls ? null : kind === "homeroom"
        ? HOMEROOM_SUBJECTS[(dayIndex * 3 + period - 1) % HOMEROOM_SUBJECTS.length]
        : kind === "multi" ? (Number(cls[0]) <= 4 ? "音楽" : "家庭科")
        : kind === "senka" ? "英語" : "理科";
    }
  });
  return { schedule, subjectSchedule };
}

function englishPlans(term: number): GradeSubjectPlan[] {
  return [1, 5, 6].map(grade => {
    const unitId = `sample-${term}-${grade}-unit`;
    const content = ["あいさつをしてみよう", "好きなものを伝えよう", "友達にたずねよう", "聞いてわかったことを伝えよう", "ペアで紹介しよう", "学んだことを振り返ろう"];
    return {
      id: `${grade}年|||英語`, grade: `${grade}年`, subject: "英語",
      units: [{ id: unitId, name: `第${term}学期の会話練習（架空の計画）`, plannedPeriods: content.length }],
      lessons: content.map((text, i) => ({ id: `${unitId}-${i}`, unitId, unitPeriod: i + 1, content: text })),
    };
  });
}

/** Entirely authored fixtures. Never copy operational records or shift stored dates. */
export function createSyntheticSample(kind: SampleKind, today = new Date()): TimetableFile {
  const year = getSampleFiscalYear(today);
  const counts = kind === "homeroom" ? [0, 0, 0, 1, 0, 0]
    : kind === "multi" ? [0, 0, 2, 2, 2, 2]
    : kind === "senka" ? [2, 2, 2, 2, 2, 2]
    : kind === "ab_week" ? [0, 0, 0, 4, 4, 4] : [0, 0, 0, 3, 3, 4];
  const classes = counts.flatMap((count, grade) => Array.from({ length: count }, (_, i) => `${grade + 1}年${i + 1}組`));
  const subjectNames = kind === "homeroom" ? HOMEROOM_SUBJECTS : kind === "multi" ? ["音楽", "家庭科"] : kind === "senka" ? ["英語"] : ["理科"];
  const titles: Record<SampleKind, string> = {
    homeroom: "担任サンプル（4年1組・架空）", single: "理科専科サンプル（架空）",
    multi: "音楽・家庭科サンプル（架空）", senka: "英語専科サンプル（架空）", ab_week: "A週・B週サンプル（架空）",
  };
  const file = createNewTimetableFile(titles[kind], "架空のサンプル小学校", `${year}年度`, kind === "homeroom" ? "homeroom" : kind === "multi" || kind === "senka" ? "multi_subject" : "single_subject");
  file.meta.createdAt = file.meta.updatedAt = today.toISOString();
  file.subjects = subjectNames.map((name, i) => ({ name, color: ["#2563eb", "#16a34a", "#d97706", "#9333ea"][i % 4] }));
  const calendar = new Holidays("JP");
  const holidays = [year, year + 1].flatMap(y => calendar.getHolidays(y))
    .filter(h => h.type === "public").map(h => ({ date: h.date.slice(0, 10), name: h.name }));
  const patternA = makeSchedule(kind, classes);
  const patternB = makeSchedule(kind, classes, 1);
  const ranges = [[`${year}-04-07`, `${year}-07-20`], [`${year}-09-01`, `${year}-12-24`], [`${year + 1}-01-08`, `${year + 1}-03-24`]];
  const semesters: SemesterData[] = ranges.map(([startDate, endDate], i) => {
    const semester: SemesterMeta = {
      semesterNumber: (i + 1) as 1 | 2 | 3, semesterSystem: "trimester", startDate, endDate,
      hasSaturday: false, hasSunday: false, schoolType: "elementary", gradeClassCounts: counts,
      classList: classes, ...(kind === "homeroom" ? { homeroomClass: "4年1組" } : {}),
      baseSchedule: patternA.schedule, subjectSchedule: patternA.subjectSchedule,
      ...(kind === "ab_week" ? { baseSchedules: [{ label: "A週", ...patternA }, { label: "B週", ...patternB }], weekCycleStart: startDate } : {}),
      holidays: holidays.filter(h => h.date >= startDate && h.date <= endDate),
      periodTimes: {
        1: { start: "08:45", end: "09:30" }, 2: { start: "09:40", end: "10:25" },
        3: { start: "10:45", end: "11:30" }, 4: { start: "11:40", end: "12:25" },
        5: { start: "13:30", end: "14:15" }, 6: { start: "14:25", end: "15:10" },
      },
    };
    const base = generateBaseEntries(startDate, endDate, { ...semester, periodsPerDay: 6 });
    const firstTeachingDay = base.find(e => !semester.holidays!.some(h => h.date === e.date))!;
    const ops: OverrideOp[] = [
      { id: `sample-${kind}-${i}-memo`, op: "set_period_reason", date: firstTeachingDay.date, period: 1, reason: "サンプルの変更メモ（架空）" },
      { id: `sample-${kind}-${i}-event`, op: "add_day_event", date: firstTeachingDay.date,
        event: { id: `sample-${kind}-${i}-event`, title: "架空の授業参観（練習用）", category: "event", affectsClasses: false } },
    ];
    return { semester, base, ops, teachingPlans: kind === "senka" ? englishPlans(i + 1) : [] };
  });
  const date = formatDate(today);
  // During a vacation show the following term; after the final term show term 3.
  const nextTerm = semesters.findIndex(s => date <= s.semester.endDate);
  const index = nextTerm < 0 ? semesters.length - 1 : nextTerm;
  const active = semesters[index];
  return { ...file, ...active, semesters, activeSemesterIndex: index, teachingPlanHiddenSubjects: [], teachingPlanHiddenCombos: [] };
}
