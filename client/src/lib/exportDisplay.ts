import { formatDate, getWeekDates } from "./timetable";
import type { TimetableEntry } from "./timetable";

/** The preview and every calendar export must use the same selected dates/classes. */
export function filterExportEntries(
  entries: readonly TimetableEntry[], dates: ReadonlySet<string>, className?: string | null,
): TimetableEntry[] {
  return entries.filter(entry => dates.has(entry.date)).map(entry => ({
    ...entry,
    periods: entry.periods.filter(slot => !className || className === "__all__" || slot.class === className),
  }));
}

/** Keep subject-only periods visible in every human-readable export. */
export function exportLessonLabel(slot: { class?: string | null; subject?: string | null } | undefined): string {
  return [slot?.class, slot?.subject].filter(Boolean).join("\n");
}

export function initialExportWeek(weeks: string[], visibleMonday: string): string {
  if (weeks.includes(visibleMonday)) return visibleMonday;
  return weeks.find(week => week >= visibleMonday) ?? weeks[weeks.length - 1] ?? "";
}

/** Weekend columns follow dated entries, including intentionally empty school days. */
export function exportWeekDates(monday: string, entries: readonly { date: string }[]): string[] {
  const start = new Date(`${monday}T00:00:00`);
  const saturday = new Date(start); saturday.setDate(start.getDate() + 5);
  const sunday = new Date(start); sunday.setDate(start.getDate() + 6);
  return getWeekDates(start, {
    includeSaturday: entries.some(entry => entry.date === formatDate(saturday)),
    includeSunday: entries.some(entry => entry.date === formatDate(sunday)),
  });
}

export function exportWeekEndLabel(weekDates: string[], language: "ja" | "en"): string {
  const end = new Date(`${weekDates[weekDates.length - 1]}T00:00:00`);
  const day = language === "ja" ? ["日", "月", "火", "水", "木", "金", "土"][end.getDay()]
    : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][end.getDay()];
  return language === "ja" ? `${end.getMonth() + 1}月${end.getDate()}日（${day}）`
    : `${end.getMonth() + 1}/${end.getDate()} (${day})`;
}
