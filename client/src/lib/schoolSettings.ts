import type { SemesterMeta, TimetableFile, TimetableMode } from "./timetableFile";

export type SchoolMetaPatch = { school?: string; year?: string };
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
type Schedule = Record<string, Record<number, string | null>> | undefined;
const normalizedSchedule = (schedule: Schedule) => DAYS.map(day =>
  Object.entries(schedule?.[day] ?? schedule?.[day.toLowerCase()] ?? {})
    .filter(([, value]) => value != null && value !== "")
    .sort(([a], [b]) => Number(a) - Number(b)));
const monday = (value: string) => {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
};

/** Compare the meaning of templates, including unused weekdays and every rotation. */
export function sameScheduleSettings(a: SemesterMeta, b: SemesterMeta): boolean {
  const signature = (semester: SemesterMeta) => {
    const patterns = semester.baseSchedules?.length ? semester.baseSchedules : [{
      schedule: semester.baseSchedule, subjectSchedule: semester.subjectSchedule,
    }];
    return JSON.stringify({
      start: semester.startDate, end: semester.endDate,
      saturday: !!semester.hasSaturday, sunday: !!semester.hasSunday,
      patterns: patterns.map(pattern => [normalizedSchedule(pattern.schedule), normalizedSchedule(pattern.subjectSchedule)]),
      cycle: patterns.length > 1 ? monday(semester.weekCycleStart ?? semester.startDate) : null,
      overrides: Object.entries(semester.weekPatternOverrides ?? {}).sort(([a], [b]) => a.localeCompare(b)),
      homeroom: semester.homeroomClass ?? "",
      homeroomSubjects: normalizedSchedule(semester.homeroomSubjectSchedule),
      homeroomTeachers: normalizedSchedule(semester.homeroomTeacherSchedule),
    });
  };
  return signature(a) === signature(b);
}

/** Defaults mirror the settings form, so opening an old file is not itself an edit. */
export function isSchoolMetadataOnlyChange(
  file: TimetableFile, next: SemesterMeta, nextMode: TimetableMode, patch: SchoolMetaPatch, keepOverrides: boolean,
): boolean {
  const previous = file.semester;
  if (!previous || !keepOverrides || (file.meta.mode ?? "single_subject") !== nextMode || !sameScheduleSettings(previous, next)) return false;
  const metadata = (semester: SemesterMeta, school: string | undefined, year: string | undefined) => {
    const type = semester.schoolType ?? "elementary";
    const count = type === "elementary" ? 6 : 3;
    return JSON.stringify({ school: school?.trim() ?? "", year: year?.match(/\d{4}/)?.[0] ?? patch.year?.match(/\d{4}/)?.[0],
      type, semester: semester.semesterNumber, system: semester.semesterSystem ?? "trimester",
      counts: Array.from({ length: count }, (_, i) => semester.gradeClassCounts?.[i] ?? 3),
      custom: [...(semester.customClasses ?? [])].sort(),
    });
  };
  return metadata(previous, file.meta.school, file.meta.year) !== metadata(next, patch.school ?? file.meta.school, patch.year ?? file.meta.year);
}

/** Only school fields are copied; historical base entries, overrides and templates retain their identity. */
export function patchSchoolMetadata(file: TimetableFile, index: number, next: SemesterMeta, patch: SchoolMetaPatch): TimetableFile {
  const previous = file.semester ?? file.semesters?.[index]?.semester;
  if (!previous || !sameScheduleSettings(previous, next)) throw new Error("時間割の設定も変更されています。変更内容をもう一度確認してください。");
  const semester = { ...previous, semesterNumber: next.semesterNumber, semesterSystem: next.semesterSystem,
    schoolType: next.schoolType, gradeClassCounts: next.gradeClassCounts, classList: next.classList, customClasses: next.customClasses };
  return { ...file, semester,
    semesters: file.semesters?.map((item, i) => i === index ? { ...item, semester } : item),
    meta: { ...file.meta, ...patch, updatedAt: new Date().toISOString() },
  };
}
