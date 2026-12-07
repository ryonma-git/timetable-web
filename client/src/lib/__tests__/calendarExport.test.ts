import { describe, expect, it } from "vitest";
import { exportToICS } from "../icsExport";
import { filterExportEntries } from "../exportDisplay";
import type { TimetableEntry } from "../timetable";
import type { SemesterMeta } from "../timetableFile";

const entries: TimetableEntry[] = [{ date: "2026-11-17", weekday: "Tue", weekday_jp: "火", periods: [
  { period: 1, class: "4年1組", subject: "国語", reason: "読書\n振替;確認,済\\注意" },
  { period: 2, class: "5年1組", subject: "理科" },
  { period: 3, class: null, subject: "打ち合わせ" },
] }];
const semester = { periodTimes: { 1: { start: "08:45", end: "09:30" } } } as unknown as SemesterMeta;

describe("calendar export selections and encoding", () => {
  it("exports only the selected class without mutating the timetable", () => {
    const filtered = filterExportEntries(entries, new Set(["2026-11-17"]), "4年1組");
    const ics = exportToICS({ entries: filtered, semester, title: "架空の時間割" });
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(ics).toContain("国語（4年1組）");
    expect(ics).not.toContain("5年1組");
    expect(entries[0].periods).toHaveLength(3);
    expect(filterExportEntries(entries, new Set(["2026-11-18"]), null)).toEqual([]);
    expect(filterExportEntries(entries, new Set(["2026-11-17"]), "__all__")[0].periods).toHaveLength(3);
  });
  it("uses Japan's scheduled time and escapes multiline notes without new ICS properties", () => {
    const ics = exportToICS({ entries: [entries[0]], semester, title: "架空\r\nBEGIN:VEVENT" });
    expect(ics).toContain("DTSTART:20261116T234500Z");
    expect(ics).toContain("DTEND:20261117T003000Z");
    expect(ics).toContain("X-WR-CALNAME:架空\\nBEGIN:VEVENT\r\n");
    expect(ics).toContain("DESCRIPTION:備考: 読書\\n振替\\;確認\\,済\\\\注意\\n1限\r\n");
    expect(ics.split("\r\n").filter(line => line === "BEGIN:VEVENT")).toHaveLength(3);
  });
  it("skips untimed lessons without leaving incomplete events", () => {
    const ics = exportToICS({ entries, semester, title: "架空", fallbackToAllDay: false });
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(ics.match(/END:VEVENT/g)).toHaveLength(1);
  });
  it("does not inject ICS lines through class names or split multibyte characters", () => {
    const data = [{ ...entries[0], periods: [{ period: 1, class: "組\r\nBEGIN:VEVENT", subject: "長い教科".repeat(20) }] }];
    const ics = exportToICS({ entries: data, semester, title: "長いタイトル".repeat(20) });
    expect(ics.split("\r\n").filter(line => line === "BEGIN:VEVENT")).toHaveLength(1);
    expect(ics).not.toContain("�");
    expect(ics.split("\r\n").every(line => new TextEncoder().encode(line).length <= 75)).toBe(true);
  });
});
