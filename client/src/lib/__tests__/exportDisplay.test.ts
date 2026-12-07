import { afterEach, describe, expect, it, vi } from "vitest";
import { exportLessonLabel, initialExportWeek, exportWeekDates, exportWeekEndLabel } from "../exportDisplay";
import { exportTimetableExcel } from "../exportUtils";
import { exportTimetablePdf } from "../timetablePdfExport";
import type { TimetableEntry } from "../timetable";

const drawing = vi.hoisted(() => ({ text: [] as string[], colors: [] as number[][], saves: [] as string[] }));
vi.mock("../pdfFont", async importOriginal => ({ ...(await importOriginal<typeof import("../pdfFont")>()), loadPdfJapaneseFont: async () => "fixture" }));
vi.mock("jspdf", () => ({ jsPDF: class {
  getFont() { return { metadata: { characterToGlyph: () => 1 } }; }
  addFileToVFS() {} addFont() {} addPage() {} line() {} rect() {}
  setDrawColor() {} setFillColor() {} setFont() {} setFontSize() {} setLineWidth() {}
  setTextColor(...rgb: number[]) { drawing.colors.push(rgb); }
  splitTextToSize(text: string) { return text.split("\n"); }
  text(text: string) { drawing.text.push(text); }
  save(name: string) { drawing.saves.push(name); }
} }));
const entries: TimetableEntry[] = [{ date: "2026-11-02", weekday: "Mon", weekday_jp: "月", periods: [
  { period: 1, class: "5年1組", subject: "英語" },
  { period: 2, class: null, subject: "国語" },
  { period: 3, class: null },
] }];
afterEach(() => vi.unstubAllGlobals());

describe("export defaults and complete lesson content", () => {
  it("opens on the visible week and clamps a week outside the term", () => {
    const weeks = ["2026-10-26", "2026-11-02", "2026-11-09"];
    expect(initialExportWeek(weeks, "2026-11-02")).toBe("2026-11-02");
    expect(initialExportWeek(weeks, "2026-10-19")).toBe("2026-10-26");
    expect(initialExportWeek(weeks, "2026-11-16")).toBe("2026-11-09");
    expect(initialExportWeek([], "2026-11-02")).toBe("");
    expect(exportLessonLabel(entries[0].periods[1])).toBe("国語");
  });
  it("writes class plus subject and subject-only periods into the actual Excel workbook", async () => {
    let saved: Blob | undefined;
    vi.stubGlobal("URL", { createObjectURL: (blob: Blob) => { saved = blob; return "blob:fixture"; }, revokeObjectURL: () => {} });
    vi.stubGlobal("document", { createElement: () => ({ click: () => {} }) });
    await exportTimetableExcel(entries, ["2026-11-02"], "架空検証", null, {}, false);
    const ExcelJS = await import("exceljs");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await saved!.arrayBuffer());
    const sheet = workbook.worksheets[0];
    expect(sheet.getCell("B2").value).toBe("5年1組\n英語");
    expect(sheet.getCell("B3").value).toBe("国語");
    expect(sheet.getCell("B4").value).toBe("");
  });
  it("draws both subjects in the PDF with visible text and honors class filtering", async () => {
    const options = { weeksToPrint: ["2026-11-02"], effectiveEntries: entries, holidays: [], gradeColors: {},
      filterClass: "__all__", showReason: true, showEmptyCells: true, orientation: "landscape" as const,
      title: "架空検証", semLabel: "2学期", schoolName: "架空校" };
    drawing.text.length = 0;
    await exportTimetablePdf(options);
    expect(drawing.text).toContain("英語");
    expect(drawing.text).toContain("国語");
    expect(drawing.colors).toContainEqual([51, 51, 51]);
    expect(drawing.saves).toHaveLength(1);
    drawing.text.length = 0;
    await exportTimetablePdf({ ...options, filterClass: "5年1組" });
    expect(drawing.text).toContain("英語");
    expect(drawing.text).not.toContain("国語");
  });
  it("includes dated Saturday/Sunday columns, even empty ones, only in their own week", async () => {
    const weekendEntries: TimetableEntry[] = [...entries,
      { date: "2026-11-07", weekday: "Sat", weekday_jp: "土", periods: [{ period: 1, class: null }] },
      { date: "2026-11-08", weekday: "Sun", weekday_jp: "日", periods: [{ period: 1, class: null, subject: "休日授業" }] },
    ];
    const dates = exportWeekDates("2026-11-02", weekendEntries);
    expect(dates).toHaveLength(7);
    expect(dates.slice(-2)).toEqual(["2026-11-07", "2026-11-08"]);
    expect(exportWeekEndLabel(dates, "ja")).toBe("11月8日（日）");
    expect(exportWeekDates("2026-11-09", weekendEntries)).toHaveLength(5);
    expect(exportWeekDates("2026-11-02", weekendEntries.filter(entry => entry.weekday !== "Sun"))).toHaveLength(6);
    let saved: Blob | undefined;
    vi.stubGlobal("URL", { createObjectURL: (blob: Blob) => { saved = blob; return "blob:fixture"; }, revokeObjectURL: () => {} });
    vi.stubGlobal("document", { createElement: () => ({ click: () => {} }) });
    await exportTimetableExcel(weekendEntries, ["2026-11-02"], "架空検証", null, {}, false);
    const ExcelJS = await import("exceljs");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await saved!.arrayBuffer());
    expect(workbook.worksheets[0].getCell("G1").value).toContain("11/7");
    expect(workbook.worksheets[0].getCell("H1").value).toContain("11/8");
    expect(workbook.worksheets[0].getCell("H2").value).toBe("休日授業");
    drawing.text.length = 0;
    await exportTimetablePdf({ weeksToPrint: ["2026-11-02"], effectiveEntries: weekendEntries, holidays: [], gradeColors: {},
      filterClass: "__all__", showReason: true, showEmptyCells: true, orientation: "landscape",
      title: "架空検証", semLabel: "2学期", schoolName: "架空校" });
    expect(drawing.text).toContain("11/7（土）");
    expect(drawing.text).toContain("11/8（日）");
    expect(drawing.text).toContain("休日授業");
    expect(drawing.text.some(text => text.endsWith("11月8日（日）"))).toBe(true);
  });

});
