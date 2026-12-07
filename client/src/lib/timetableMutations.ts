import { applyOverrides, formatDate, getMondayOfWeek, type AuditEntry, type OverrideOp, type TimetableEntry } from './timetable';
import { generateBaseEntries, type SemesterMeta, type SubjectDef, type TimetableFile, type GradeSubjectPlan } from './timetableFile';
import { isValidScheduleDate } from './timetableSettings';

/** Validate the whole new operation batch before applying either side of a move/swap. */
export function validateOperationTargets(base: TimetableEntry[], ops: OverrideOp[], semester?: SemesterMeta): AuditEntry[] {
  const days = new Map(base.map(day => [day.date, day]));
  const failures = ops.map(op => {
    const day = days.get(op.date);
    if (!day || (semester && (op.date < semester.startDate || op.date > semester.endDate))) return `${op.date} はこの学期の授業日ではありません。`;
    if (op.period !== undefined && (op.period as unknown) !== 'all' && !day.periods.some(slot => slot.period === op.period)) return `${op.date} の${op.period}限は存在しません。`;
    return null;
  });
  if (!failures.some(Boolean)) return [];
  // One result per submitted operation allows import UIs to report an atomic rejection accurately.
  return ops.map((op, index) => ({ id: `rejected-${index}`, level: 'error', date: op.date, period: op.period, opType: op.op,
    message: failures[index] ?? '対象外の日付・時限が含まれるため、この変更は適用していません。' }));
}

/** A date-range replacement uses document dates, never a UTC conversion of local midnight. */
export function buildFullReplacementOps(base: TimetableEntry[], range: { start: string; end: string }, ops: OverrideOp[]): OverrideOp[] {
  if (!isValidScheduleDate(range.start) || !isValidScheduleDate(range.end) || range.start > range.end) throw new Error('書き換える期間を正しく指定してください。');
  if (ops.some(op => op.date < range.start || op.date > range.end)) throw new Error('指定した期間外の変更が含まれています。');
  return [...base.filter(day => day.date >= range.start && day.date <= range.end).flatMap(day => day.periods.map(slot => ({
    op: 'clear_period_class' as const, date: day.date, period: slot.period, clear_all_classes: true,
  }))), ...ops];
}

export function toggleTemporaryWeekend(base: TimetableEntry[], ops: OverrideOp[], semester: SemesterMeta, monday: string, day: 'saturday' | 'sunday') {
  if (!isValidScheduleDate(monday) || formatDate(getMondayOfWeek(new Date(`${monday}T00:00:00`))) !== monday) throw new Error('週の開始日が正しくありません。');
  const date = new Date(`${monday}T00:00:00`); date.setDate(date.getDate() + (day === 'saturday' ? 5 : 6));
  const dateString = formatDate(date);
  if (dateString < semester.startDate || dateString > semester.endDate) throw new Error('学期の期間外には臨時授業日を追加できません。');
  const enabled = !semester.weekendOverrides?.[monday]?.[day];
  const effectiveDay = applyOverrides(base, ops).effective.find(entry => entry.date === dateString);
  if (!enabled && effectiveDay && (effectiveDay.dayReason || effectiveDay.dayEvents?.length || effectiveDay.periods.some(slot => slot.class || slot.subject || slot.reason || slot.homeroomSubject || slot.homeroomTeacher))) {
    throw new Error('授業や予定が残っています。別の日に移すか削除してから臨時授業日を解除してください。');
  }
  const nextSemester = { ...semester, weekendOverrides: { ...semester.weekendOverrides, [monday]: { ...semester.weekendOverrides?.[monday], [day]: enabled } } };
  let nextBase = base;
  if (enabled && !base.some(entry => entry.date === dateString)) {
    const periodsPerDay = Math.max(6, ...base.flatMap(entry => entry.periods.map(slot => slot.period)));
    const blank = generateBaseEntries(dateString, dateString, { hasSaturday: true, hasSunday: true, periodsPerDay });
    nextBase = [...base, ...blank].sort((a, b) => a.date.localeCompare(b.date));
  } else if (!enabled) nextBase = base.filter(entry => entry.date !== dateString);
  return { semester: nextSemester, base: nextBase, ops: enabled ? ops : ops.filter(op => op.date !== dateString) };
}

/** Rebuild this week only, retaining individual overrides and unrelated dates. */
export function changeWeekPattern(base: TimetableEntry[], semester: SemesterMeta, monday: string, index: number | null) {
  const count = semester.baseSchedules?.length ?? 0;
  if (!isValidScheduleDate(monday) || formatDate(getMondayOfWeek(new Date(`${monday}T00:00:00`))) !== monday || count < 2 || (index !== null && (!Number.isInteger(index) || index < 0 || index >= count))) throw new Error('週パターンの指定が正しくありません。');
  const overrides = { ...semester.weekPatternOverrides };
  if (index === null) delete overrides[monday]; else overrides[monday] = index;
  const nextSemester = { ...semester, weekPatternOverrides: overrides };
  const end = new Date(`${monday}T00:00:00`); end.setDate(end.getDate() + 6);
  const lastDate = formatDate(end);
  const start = monday < semester.startDate ? semester.startDate : monday;
  const finish = lastDate > semester.endDate ? semester.endDate : lastDate;
  if (start > finish) throw new Error('学期の期間外の週は変更できません。');
  const regenerated = new Map(generateBaseEntries(start, finish, { ...nextSemester, periodsPerDay: Math.max(6, ...base.flatMap(entry => entry.periods.map(slot => slot.period))), weekCycleStart: semester.weekCycleStart ?? semester.startDate }).map(entry => [entry.date, entry]));
  const nextBase = base.map(entry => {
    const replacement = regenerated.get(entry.date);
    return replacement ? { ...replacement, dayReason: entry.dayReason, dayEvents: entry.dayEvents } : entry;
  });
  return { semester: nextSemester, base: nextBase };
}

/** Rename references throughout one document; IDs belonging to other subjects remain untouched. */
export function renameTimetableSubject(file: TimetableFile, oldName: string, updated: SubjectDef): TimetableFile {
  const newName = updated.name.trim();
  if (!newName) throw new Error('教科名を入力してください。');
  if (newName !== oldName && file.subjects?.some(subject => subject.name === newName)) throw new Error('同じ名前の教科が登録されています。');
  if (newName === oldName) return { ...file, subjects: (file.subjects ?? []).map(subject => subject.name === oldName ? { ...updated, name: newName } : subject), meta: { ...file.meta, updatedAt: new Date().toISOString() } };
  const rename = (value: string | null | undefined) => value === oldName ? newName : value;
  const schedule = (value: SemesterMeta['subjectSchedule']) => value && Object.fromEntries(Object.entries(value).map(([day, slots]) => [day, Object.fromEntries(Object.entries(slots).map(([period, subject]) => [period, rename(subject) ?? null]))]));
  const meta = (value: SemesterMeta | undefined): SemesterMeta | undefined => value && ({ ...value,
    subjectSchedule: schedule(value.subjectSchedule), homeroomSubjectSchedule: schedule(value.homeroomSubjectSchedule),
    baseSchedules: value.baseSchedules?.map(pattern => ({ ...pattern, subjectSchedule: schedule(pattern.subjectSchedule) })),
  });
  const base = (entries: TimetableEntry[]) => entries.map(day => ({ ...day, periods: day.periods.map(slot => ({ ...slot, subject: rename(slot.subject), homeroomSubject: rename(slot.homeroomSubject) })) }));
  const ops = (entries: OverrideOp[] = []) => entries.map(op => ({ ...op, subject: rename(op.subject), homeroomSubject: rename(op.homeroomSubject) }));
  const planIdMap = new Map<string, string>();
  const plans = (entries: GradeSubjectPlan[] | undefined) => entries?.map(plan => {
    if (plan.subject !== oldName) return plan;
    const id = plan.id === `${plan.grade}|||${oldName}` ? `${plan.grade}|||${newName}` : plan.id;
    planIdMap.set(plan.id, id);
    return { ...plan, id, subject: newName };
  });
  const teachingPlans = plans(file.teachingPlans);
  const semesters = file.semesters?.map(item => ({ ...item, semester: meta(item.semester)!, base: base(item.base), ops: ops(item.ops), teachingPlans: plans(item.teachingPlans) }));
  return { ...file, subjects: (file.subjects ?? []).map(subject => subject.name === oldName ? { ...updated, name: newName } : subject),
    semester: meta(file.semester), base: base(file.base), ops: ops(file.ops), semesters, teachingPlans,
    teachingPlanHiddenSubjects: file.teachingPlanHiddenSubjects?.map(subject => rename(subject)!),
    teachingPlanHiddenCombos: file.teachingPlanHiddenCombos?.map(id => planIdMap.get(id) ?? (id.endsWith(`|||${oldName}`) ? `${id.slice(0, -oldName.length)}${newName}` : id)),
    meta: { ...file.meta, updatedAt: new Date().toISOString() },
  };
}
