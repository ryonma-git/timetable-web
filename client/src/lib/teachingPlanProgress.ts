import type { TimetableEntry } from './timetable';
import type { GradeSubjectPlan, HolidayEntry, LessonPlanEntry } from './timetableFile';

/** A single definition of lessons that actually count on school days. */
export function maskClosedDays(entries: TimetableEntry[], holidays: Array<HolidayEntry | string>): TimetableEntry[] {
  const closed = new Set(holidays.map(item => typeof item === 'string' ? item : item.date));
  if (closed.size === 0) return entries;
  return entries.map(day => closed.has(day.date) ? { ...day, periods: day.periods.map(slot => ({ ...slot, class: null, subject: null })) } : day);
}

export function mapPlanRowsToSlots(lessons: LessonPlanEntry[], cls: string, maxRows: number, slotCount: number) {
  const rowSlot = new Map<number, number>();
  const overflow = new Set<number>();
  let nextSlot = 0;
  let lastSlot = -1;
  for (let row = 1; row <= maxRows; row++) {
    const override = lessons[row - 1]?.classOverrides?.[cls];
    if (override?.advanced && !override.delayed && lastSlot >= 0) { rowSlot.set(row, lastSlot); continue; }
    if (override?.delayed) nextSlot++;
    if (nextSlot < slotCount) { rowSlot.set(row, nextSlot); lastSlot = nextSlot; }
    else if (slotCount > 0) { overflow.add(row); lastSlot = -1; }
    nextSlot++;
  }
  return { rowSlot, overflow };
}

export function computeClassLessonSlots(
  effectiveEntries: TimetableEntry[],
  targetClass: string,
  targetSubject: string,
): Array<{ date: string; period: number; weekday_jp: string }> {
  const slots: Array<{ date: string; period: number; weekday_jp: string }> = [];
  for (const entry of effectiveEntries) {
    for (const slot of entry.periods) {
      if (slot.class === targetClass && slot.subject === targetSubject) {
        slots.push({ date: entry.date, period: slot.period, weekday_jp: entry.weekday_jp });
      }
    }
  }
  slots.sort((a, b) => a.date.localeCompare(b.date) || a.period - b.period);
  return slots;
}


export type ClassPlanRowStatus = "past" | "today" | "next" | "future" | "overflow" | "none";

export interface ClassPlanRow {
  n: number;                  // 1-based 計画行
  unitName: string;
  unitColorIdx: number;
  content: string;            // 実効内容（lesson上書き → 単元マスター → 空）
  unitPeriod: number;
  slot?: { date: string; period: number; weekday_jp: string };
  status: ClassPlanRowStatus;
  delayed: boolean;
  advanced: boolean;
}

export interface ClassPlanProgress {
  rows: ClassPlanRow[];
  totalSlots: number;
  completedCount: number;
  currentRow?: ClassPlanRow;  // 直近完了（過去の最後）
  todayRows: ClassPlanRow[];
  nextRow?: ClassPlanRow;     // 今日 or 次回の最初
  hasOverflow: boolean;
}

export function computeClassPlanProgress(
  plan: GradeSubjectPlan,
  cls: string,
  effectiveEntries: TimetableEntry[],
  asOf: string,
): ClassPlanProgress {
  const slots = computeClassLessonSlots(effectiveEntries, cls, plan.subject);

  // 計画レイアウト（単元順 × plannedPeriods）
  const plannedRows: Array<{ unitId: string; unitPeriod: number }> = [];
  for (const unit of plan.units) {
    const periods = Math.max(0, unit.plannedPeriods || 0);
    for (let i = 0; i < periods; i++) plannedRows.push({ unitId: unit.id, unitPeriod: i + 1 });
  }
  const unitIndexMap = new Map<string, number>();
  plan.units.forEach((u, i) => unitIndexMap.set(u.id, i));

  const maxSlots = Math.max(plan.lessons.length, slots.length, plannedRows.length, 0);

  const { rowSlot, overflow: overflowSet } = mapPlanRowsToSlots(plan.lessons, cls, maxSlots, slots.length);

  const unitCounts = new Map<string, number>();
  const rows: ClassPlanRow[] = [];
  let completedCount = 0;
  const todayRows: ClassPlanRow[] = [];
  let nextRow: ClassPlanRow | undefined;
  let currentRow: ClassPlanRow | undefined;

  for (let i = 0; i < maxSlots; i++) {
    const n = i + 1;
    const entry = plan.lessons[i] ?? null;
    const plannedSlot = plannedRows[i] ?? null;
    const overrideUnitId = entry?.unitId ?? "";
    const effectiveUnitId = overrideUnitId || (plannedSlot?.unitId ?? "");
    const unit = effectiveUnitId ? (plan.units.find(u => u.id === effectiveUnitId) ?? null) : null;
    const unitColorIdx = unit ? (unitIndexMap.get(unit.id) ?? 0) : 0;

    let unitPeriod = 0;
    if (effectiveUnitId) {
      const c = (unitCounts.get(effectiveUnitId) ?? 0) + 1;
      unitCounts.set(effectiveUnitId, c);
      unitPeriod = c;
    }
    let content = entry?.content ?? "";
    if (!content && unit && unitPeriod > 0) {
      content = unit.lessons?.find(l => l.period === unitPeriod)?.content ?? "";
    }

    const ov = entry?.classOverrides?.[cls];
    const delayed = !!ov?.delayed;
    const advanced = !!ov?.advanced && !delayed;
    if (ov?.content) content = ov.content;

    const sIdx = rowSlot.get(n);
    const slot = sIdx !== undefined ? slots[sIdx] : undefined;
    const isOverflow = overflowSet.has(n);

    let status: ClassPlanRowStatus = "none";
    if (slot) {
      if (slot.date < asOf) status = "past";
      else if (slot.date === asOf) status = "today";
      else status = "future";
    } else if (isOverflow) {
      status = "overflow";
    }

    const r: ClassPlanRow = {
      n, unitName: unit?.name ?? "", unitColorIdx, content, unitPeriod,
      slot, status, delayed, advanced,
    };
    rows.push(r);

    if (status === "past") { completedCount++; currentRow = r; }
    else if (status === "today") { todayRows.push(r); }
  }
  // 次回 = 今日の最初 → なければ最初のfuture
  nextRow = todayRows[0] ?? rows.find(r => r.status === "future");

  return {
    rows,
    totalSlots: slots.length,
    completedCount,
    currentRow,
    todayRows,
    nextRow,
    hasOverflow: overflowSet.size > 0,
  };
}

export function buildLessonPlanLookup(plans: GradeSubjectPlan[], entries: TimetableEntry[]) {
  const lookup = new Map<string, { lessonNo: string; content: string; unitName: string }>();
  for (const plan of plans) {
    const prefix = plan.grade.endsWith('年') ? plan.grade : `${plan.grade}年`;
    const classes = new Set(entries.flatMap(day => day.periods.filter(slot => slot.subject === plan.subject && slot.class?.startsWith(prefix)).map(slot => slot.class!)));
    for (const cls of Array.from(classes)) {
      for (const row of computeClassPlanProgress(plan, cls, entries, '').rows) {
        if (!row.slot || (!row.content && !row.unitName)) continue;
        const key = `${cls}|${plan.subject}|${row.slot.date}|${row.slot.period}`;
        const previous = lookup.get(key);
        lookup.set(key, {
          lessonNo: previous ? `${previous.lessonNo}・${row.n}` : String(row.n),
          content: [previous?.content, row.content].filter(Boolean).join(' / '),
          unitName: Array.from(new Set([previous?.unitName, row.unitName].filter(Boolean))).join(' / '),
        });
      }
    }
  }
  return lookup;
}
