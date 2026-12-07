import { applyOverrides, type OverrideOp, type TimetableEntry } from "./timetable";
import { generateBaseEntries, type SemesterMeta } from "./timetableFile";

export function isValidScheduleDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Rebuild both class and subject layers together, preserving all dates before the boundary. */
export function rebuildSemesterSchedule(
  previousBase: TimetableEntry[], previousOps: OverrideOp[], semester: SemesterMeta,
  options: { applyFrom?: string; keepOverrides?: boolean } = {},
) {
  const { startDate, endDate } = semester;
  if (!isValidScheduleDate(startDate) || !isValidScheduleDate(endDate) || startDate > endDate) {
    throw new Error("学期の開始日と終了日を正しく指定してください。");
  }
  const boundary = options.applyFrom ?? startDate;
  if (!isValidScheduleDate(boundary) || boundary < startDate || boundary > endDate) {
    throw new Error("適用開始日は学期の期間内で指定してください。");
  }
  const previousByDate = new Map(previousBase.map(entry => [entry.date, entry]));
  const rebuilt = generateBaseEntries(boundary, endDate, {
    ...semester,
    // Applying mid-semester must not restart an A/B rotation at A.
    weekCycleStart: semester.weekCycleStart ?? startDate,
  }).map(entry => {
    const previous = previousByDate.get(entry.date);
    return previous ? { ...entry, dayReason: previous.dayReason, dayEvents: previous.dayEvents } : entry;
  });
  const base = options.applyFrom
    ? [...previousBase.filter(entry => entry.date < boundary), ...rebuilt]
    : rebuilt;
  // Calendar events/day notes are independent of changing the weekly lesson template.
  const ops = previousOps.filter(op => options.keepOverrides !== false ||
    (options.applyFrom && op.date < boundary) ||
    op.op === "set_day_reason" || op.op.endsWith("_day_event"));
  const { effective, audit } = applyOverrides(base, ops);
  const oldEffective = applyOverrides(previousBase, previousOps).effective;
  const oldSlots = new Map(oldEffective.flatMap(entry => entry.periods.map(slot => [`${entry.date}|${slot.period}`, slot] as const)));
  const newSlots = new Map(effective.flatMap(entry => entry.periods.map(slot => [`${entry.date}|${slot.period}`, slot] as const)));
  const slotValue = (slot: TimetableEntry["periods"][number] | undefined) => JSON.stringify({
    class: slot?.class ?? null, subject: slot?.subject ?? null,
    homeroomSubject: slot?.homeroomSubject ?? null, homeroomTeacher: slot?.homeroomTeacher ?? null,
    reason: slot?.reason ?? "",
  });
  const changedSlots = Array.from(new Set([...Array.from(oldSlots.keys()), ...Array.from(newSlots.keys())]))
    .filter(key => slotValue(oldSlots.get(key)) !== slotValue(newSlots.get(key))).length;
  return { base, ops, effective, audit, changedSlots,
    removedOverrides: previousOps.length - ops.length, retainedOverrides: ops.length };
}

/** Changing rotation labels must never discard the lesson templates used on the next rebuild. */
export function resizeWeekCycle(semester: SemesterMeta, weekCount: number, weekCycleStart?: string): SemesterMeta {
  if (!Number.isInteger(weekCount) || weekCount < 1 || weekCount > 4) {
    throw new Error("週サイクルは1〜4週で指定してください。");
  }
  const first = semester.baseSchedules?.[0] ?? {
    label: "A週", schedule: semester.baseSchedule ?? {}, subjectSchedule: semester.subjectSchedule,
  };
  const patterns = Array.from({ length: weekCount }, (_, i) => {
    const source = semester.baseSchedules?.[i] ?? first;
    return { ...source, label: semester.baseSchedules?.[i]?.label ?? `${"ABCD"[i]}週`,
      schedule: structuredClone(source.schedule),
      subjectSchedule: source.subjectSchedule ? structuredClone(source.subjectSchedule) : undefined };
  });
  return { ...semester,
    baseSchedule: patterns[0].schedule, subjectSchedule: patterns[0].subjectSchedule,
    baseSchedules: weekCount > 1 ? patterns : undefined,
    weekCycleStart: weekCount > 1 ? (weekCycleStart ?? semester.weekCycleStart ?? semester.startDate) : undefined,
    weekPatternOverrides: Object.fromEntries(Object.entries(semester.weekPatternOverrides ?? {})
      .filter(([, index]) => Number.isInteger(index) && index >= 0 && index < weekCount)),
  };
}
