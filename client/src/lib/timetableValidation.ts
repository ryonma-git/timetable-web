import { z } from 'zod';

const date = z.string().refine(value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, '実在する日付を YYYY-MM-DD で指定してください');
const text = z.string();
const optionalText = text.optional();
const nullableText = text.nullable().optional();
const period = z.number().int().min(1).max(24);
const stringArray = z.array(text);
const event = z.object({ id: text.min(1), title: text.min(1), category: optionalText, notes: optionalText,
  timeStart: optionalText, timeEnd: optionalText, affectsClasses: z.boolean().optional(), targetClasses: stringArray.optional(), targetGrades: stringArray.optional() }).passthrough();
const slot = z.object({ period, class: nullableText.default(null), subject: nullableText, reason: optionalText,
  homeroomSubject: nullableText, homeroomTeacher: nullableText }).passthrough();
const day = z.object({ date, weekday: optionalText, weekday_jp: optionalText, periods: z.array(slot), dayReason: optionalText, dayEvents: z.array(event).optional() }).passthrough().superRefine((value, ctx) => {
  if (new Set(value.periods.map(item => item.period)).size !== value.periods.length) ctx.addIssue({code:'custom',message:'同じ日付に重複する時限があります'});
}).transform(value => {
  const index = new Date(`${value.date}T00:00:00Z`).getUTCDay();
  return { ...value, weekday: value.weekday ?? ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][index], weekday_jp: value.weekday_jp ?? ['日','月','火','水','木','金','土'][index] };
});
const base = z.array(day).superRefine((value, ctx) => {
  if (new Set(value.map(item => item.date)).size !== value.length) ctx.addIssue({code:'custom',message:'時間割に重複する日付があります'});
});
export const overrideOpSchema = z.object({
  id: optionalText, op: z.enum(['clear_period_class','set_period_class','set_period_reason','set_day_reason','add_day_event','remove_day_event','update_day_event']), date,
  period: z.union([period,z.literal('all')]).optional(), class: nullableText, subject: nullableText, target_class: nullableText,
  reason: optionalText, replace: z.boolean().optional(), clear_all_classes: z.boolean().optional(), applied_at: optionalText,
  homeroomSubject: nullableText, homeroomTeacher: nullableText, event: event.optional(), event_id: optionalText,
}).passthrough().superRefine((value, ctx) => {
  if ((value.op === 'set_period_class' || value.op === 'set_period_reason') && typeof value.period !== 'number') ctx.addIssue({code:'custom',message:'コマの変更には時限番号が必要です'});
  if (value.period === 'all' && value.op !== 'clear_period_class') ctx.addIssue({code:'custom',message:'全時限指定は休講操作にのみ使用できます'});
  if ((value.op === 'add_day_event' || value.op === 'update_day_event') && !value.event) ctx.addIssue({code:'custom',message:'行事の内容がありません'});
  if ((value.op === 'remove_day_event' || value.op === 'update_day_event') && !value.event_id) ctx.addIssue({code:'custom',message:'行事のIDがありません'});
}).transform(value => value.period === 'all' ? { ...value, period: undefined, clear_all_classes: true } : value);
const schedule = z.record(text,z.record(z.string().regex(/^([1-9]|1\d|2[0-4])$/),text.nullable()));
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const periodTimes = z.record(text,z.object({start:time,end:time}).passthrough());
const semester = z.object({
  semesterNumber: z.number().int().min(1).max(3).default(1), semesterSystem:z.enum(['trimester','semester']).optional(),
  startDate:date,endDate:date,hasSaturday:z.boolean().default(false),hasSunday:z.boolean().default(false),
  baseSchedule:schedule.optional(),subjectSchedule:schedule.optional(),homeroomSubjectSchedule:schedule.optional(),homeroomTeacherSchedule:schedule.optional(),
  baseSchedules:z.array(z.object({label:text,schedule,subjectSchedule:schedule.optional()}).passthrough()).max(4).optional(),
  weekCycleStart:date.optional(),weekPatternOverrides:z.record(date,z.number().int().min(0).max(3)).optional(),
  weekendOverrides:z.record(date,z.object({saturday:z.boolean().optional(),sunday:z.boolean().optional()}).passthrough()).optional(),
  customClasses:stringArray.optional(),schoolType:z.enum(['elementary','junior','high','custom']).optional(),gradeClassCounts:z.array(z.number().int().min(0).max(100)).optional(),classList:stringArray.optional(),
  holidays:z.array(z.union([date,z.object({date,name:optionalText}).passthrough()])).optional(),homeroomClass:optionalText,
  periodTimes:periodTimes.optional(),periodTimesByDay:z.record(text,periodTimes).optional(),
}).passthrough().refine(value=>value.startDate<=value.endDate,'学期の開始日が終了日より後です');
const lesson = z.object({ id:optionalText,unitId:optionalText,unitPeriod:z.number().int().min(0).optional(),content:optionalText,notes:optionalText,isSkip:z.boolean().optional(),
  classOverrides:z.record(text,z.object({delayed:z.boolean().optional(),advanced:z.boolean().optional(),content:optionalText,note:optionalText}).passthrough()).optional(),
}).passthrough();
const plans = z.array(z.object({id:text,grade:text,subject:text,units:z.array(z.object({id:text,name:text,plannedPeriods:z.number().int().min(0).max(10000),color:optionalText,notes:optionalText,
  lessons:z.array(z.object({period:z.number().int().min(1),content:text,notes:optionalText}).passthrough()).optional(),
}).passthrough()),lessons:z.array(lesson)}).passthrough());

const fileSchema = z.object({format:text,version:optionalText,meta:z.object({title:text,school:optionalText,year:optionalText,createdAt:optionalText,updatedAt:optionalText,mode:z.enum(['single_subject','homeroom','multi_subject']).optional()}).passthrough(),
  base,ops:z.array(overrideOpSchema).default([]),semester:semester.optional(),
  semesters:z.array(z.object({semester,base,ops:z.array(overrideOpSchema).default([]),teachingPlans:plans.optional()}).passthrough()).optional(),
  activeSemesterIndex:z.number().int().min(0).optional(),subjects:z.array(z.object({name:text,short:optionalText,color:optionalText}).passthrough()).default([]),
  teachingPlans:plans.optional(),teachingPlanHiddenSubjects:stringArray.optional(),teachingPlanHiddenCombos:stringArray.optional(),
}).passthrough();

/** Validate before replacing current state. Unknown extension fields are retained at every document level. */
export function validateTimetableDocument(value: unknown): unknown {
  const result = fileSchema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const label = issue.path[0] === 'semesters' || issue.path[0] === 'semester' ? '学期データ' : '時間割ファイル';
    const message = issue.code === 'custom' ? issue.message : '値の種類と必須項目を確認してください。';
    throw new Error(`${label}の形式が正しくありません（${issue.path.join('.') || 'ファイル'}）: ${message}`);
  }
  return result.data;
}
