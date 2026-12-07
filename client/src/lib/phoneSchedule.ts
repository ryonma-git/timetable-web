import { DEFAULT_GRADE_COLORS, getClassColor, getSubjectColor } from "./gradeColors";
import { applyOverrides, type PeriodSlot } from "./timetable";
import type { SemesterMeta, TimetableFile } from "./timetableFile";
import { normalizeActiveSemester } from "./timetableSnapshot";

export interface PhoneLesson {
  period: number;
  start: string;
  end: string;
  subject: string;
  place: string;
  color: string;
}

export interface PhoneDay {
  date: string;
  label: string;
  lessons: PhoneLesson[];
}

export interface PhoneSchedule {
  schema: 1;
  updatedAt: string;
  days: PhoneDay[];
}

/** Native wrappers also use this reader. Keep it independent of React, JSZip and the DOM. */
export function parsePhoneAutosave(raw: string): TimetableFile {
  const saved = JSON.parse(raw);
  // A recovery copy contains the serialized document in its data field.
  const file = typeof saved?.data === "string" && !saved.format ? JSON.parse(saved.data) : saved;
  if (file?.format !== "timetable-app/v1" || !file.meta || !Array.isArray(file.base) ||
      (file.ops != null && !Array.isArray(file.ops)) ||
      (file.semesters != null && !Array.isArray(file.semesters))) {
    throw new Error("時間割の自動保存データを読み取れません。");
  }
  return file;
}

const DAY = 86_400_000;
const WEEKDAY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const dateKey = (time: number) => new Date(time).toISOString().slice(0, 10);
const monday = (time: number) => time - ((new Date(time).getUTCDay() + 6) % 7) * DAY;
const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";
const timeOfDay = (value: unknown) =>
  typeof value === "string" && /^([01]?\d|2[0-3]):[0-5]\d$/.test(value) ? value.padStart(5, "0") : "";

function cycleLabel(semester: SemesterMeta | undefined, date: number): string {
  const patterns = semester?.baseSchedules;
  if (!semester || !patterns || patterns.length < 2) return "";
  const week = monday(date);
  const anchor = monday(Date.parse(semester.weekCycleStart ?? semester.startDate));
  const offset = (week - anchor) / (7 * DAY);
  const automatic = ((offset % patterns.length) + patterns.length) % patterns.length;
  const override = semester.weekPatternOverrides?.[dateKey(week)];
  const index = override != null && patterns[override] ? override : automatic;
  return clean(patterns[index]?.label) || ["A週", "B週", "C週", "D週"][index] || "";
}

function projectLesson(
  slot: PeriodSlot, semester: SemesterMeta | undefined, weekday: string,
  colors: Map<string, string | undefined>, homeroom: boolean,
): PhoneLesson | null {
  const subject = clean(slot.subject);
  const group = clean(slot.class);
  if (!subject && !group) return null;
  const period = slot.period;
  if (!Number.isInteger(period) || period < 1 || period > 24) return null;
  const times = semester?.periodTimesByDay?.[weekday]?.[period] ?? semester?.periodTimes?.[period];
  const custom = clean(colors.get(subject));
  const color = /^#[0-9a-f]{6}$/i.test(custom) ? custom
    : group && (!homeroom || !subject) ? getClassColor(group, DEFAULT_GRADE_COLORS).text
    : getSubjectColor(subject, {}).text;
  return {
    period, start: timeOfDay(times?.start), end: timeOfDay(times?.end),
    subject: subject || group, place: subject && group !== subject ? group : "", color: color || "",
  };
}

/**
 * Only copy fields intended for the phone. In particular, do not serialize any
 * document metadata, reasons, staff names, event notes or lesson plans.
 * Calendar arithmetic uses UTC midnight as a representation of a Japanese date,
 * so travelling or a DST change on the publisher's Mac cannot shift a lesson.
 */
export function buildPhoneSchedule(file: TimetableFile, now = new Date()): PhoneSchedule {
  const today = Math.floor((now.getTime() + 9 * 3_600_000) / DAY) * DAY;
  const days: PhoneDay[] = Array.from({ length: 14 + 1 + 56 }, (_, i) => ({
    date: dateKey(today + (i - 14) * DAY), label: "", lessons: [],
  }));
  const inRange = ({ date }: { date: string }) => days[0].date <= date && date <= days[days.length - 1].date;
  const normalized = normalizeActiveSemester(file);
  const terms = normalized.semesters?.length ? normalized.semesters : [normalized];
  const colors = new Map(file.subjects?.map(s => [s.name, s.color]));
  const active = normalized.activeSemesterIndex ?? 0;
  // Older autosaves can contain overlapping terms. Prefer the one displayed in the editor.
  const order = terms.filter((_, index) => index !== active).concat(terms[active]);
  for (const term of order) {
    const semester = term.semester;
    if (semester && (semester.endDate < days[0].date || semester.startDate > days[days.length - 1].date)) continue;
    // These dated rows already include A/B changes, temporary weekends and
    // edits to the base timetable that took effect partway through the term.
    const { effective } = applyOverrides(term.base.filter(inRange), (term.ops ?? []).filter(inRange));
    const byDate = new Map(effective.map(day => [day.date, day]));
    const holidays = new Map<string, string>();
    for (const holiday of semester?.holidays ?? []) {
      if (typeof holiday === "string") holidays.set(holiday, "休校日");
      else holidays.set(holiday.date, clean(holiday.name) || "休校日");
    }
    for (const day of days) {
      if (semester && (day.date < semester.startDate || day.date > semester.endDate)) continue;
      const entry = byDate.get(day.date);
      const holiday = holidays.get(day.date);
      if (!entry && !holiday) continue;
      const stamp = Date.parse(day.date);
      const weekday = WEEKDAY[new Date(stamp).getUTCDay()];
      const events = entry?.dayEvents?.map(event => clean(event.title)) ?? [];
      day.label = [cycleLabel(semester, stamp), holiday, ...events].filter(Boolean).join(" ・ ");
      day.lessons = [];
      if (!entry || holiday) continue;
      for (const slot of entry.periods) {
        const lesson = projectLesson(slot, semester, weekday, colors, file.meta.mode === "homeroom");
        if (lesson) day.lessons.push(lesson);
      }
      day.lessons.sort((a, b) => a.period - b.period);
    }
  }
  const updated = Date.parse(file.meta.updatedAt);
  return { schema: 1, updatedAt: Number.isFinite(updated) ? new Date(updated).toISOString() : now.toISOString(), days };
}
