import { describe, expect, it } from "vitest";
import { createNewTimetableFile, generateBaseEntries, type SemesterMeta } from "../timetableFile";
import { isSchoolMetadataOnlyChange, patchSchoolMetadata, sameScheduleSettings } from "../schoolSettings";
import { rebuildSemesterSchedule } from "../timetableSettings";

const oldSemester: SemesterMeta = {
  semesterNumber: 2, startDate: "2026-10-26", endDate: "2026-11-13", hasSaturday: false, hasSunday: false,
  baseSchedule: { mon: { 1: "5年1組" } }, subjectSchedule: { mon: { 1: "英語", 2: "国語" } },
};
const fixture = () => {
  const next = { ...oldSemester, subjectSchedule: { Mon: { 1: "英語", 2: null } } };
  const changed = rebuildSemesterSchedule(generateBaseEntries(oldSemester.startDate, oldSemester.endDate, oldSemester), [], next, { applyFrom: "2026-11-02" });
  const file = { ...createNewTimetableFile("架空検証", "架空校", "2026年度"), semester: next, base: changed.base, ops: changed.ops,
    semesters: [{ semester: next, base: changed.base, ops: changed.ops }], activeSemesterIndex: 0 };
  return { file, next };
};

describe("school information changes preserve date-scoped timetable history", () => {
  it("updates school/year without replacing earlier lessons or losing live overrides", () => {
    const { file, next } = fixture();
    file.ops.push({ op: "set_period_class", date: "2026-11-02", period: 3, class: "5年2組" });
    const patch = { school: "別の架空校", year: "2027年度" };
    expect(isSchoolMetadataOnlyChange(file, next, "single_subject", patch, true)).toBe(true);
    const updated = patchSchoolMetadata(file, 0, next, patch);
    expect(updated.base).toBe(file.base);
    expect(updated.ops).toBe(file.ops);
    expect(updated.semesters![0].base).toBe(file.semesters[0].base);
    expect(updated.semesters![0].ops).toBe(file.semesters[0].ops);
    expect(updated.base.find(day => day.date === "2026-10-26")!.periods[1].subject).toBe("国語");
    expect(updated.base.find(day => day.date === "2026-11-02")!.periods[1].subject).toBeUndefined();
    expect(updated.meta).toMatchObject(patch);
  });
  it("treats lowercase and sparse/empty maps as the same schedule", () => {
    const { file, next } = fixture();
    const normalized = { ...next, baseSchedule: { Mon: { 1: "5年1組", 2: null }, Tue: {} }, subjectSchedule: { mon: { 1: "英語" } } };
    expect(sameScheduleSettings(next, normalized)).toBe(true);
    expect(isSchoolMetadataOnlyChange(file, normalized, "single_subject", { school: "変更校" }, true)).toBe(true);
  });
  it("does not classify opening a legacy file with form defaults as metadata edits", () => {
    const { file, next } = fixture();
    const normalized = { ...next, schoolType: "elementary" as const, gradeClassCounts: [3, 3, 3, 3, 3, 3], semesterSystem: "trimester" as const, classList: ["5年1組"], customClasses: [] };
    expect(isSchoolMetadataOnlyChange(file, normalized, "single_subject", { school: "架空校", year: "2026年度" }, true)).toBe(false);
    expect(isSchoolMetadataOnlyChange({ ...file, meta: { ...file.meta, year: undefined } }, normalized, "single_subject", { year: "2026年度" }, true)).toBe(false);
  });
  it("allows intentionally reapplying an unchanged template and explicitly removing overrides", () => {
    const { file, next } = fixture();
    expect(isSchoolMetadataOnlyChange(file, next, "single_subject", {}, true)).toBe(false);
    expect(isSchoolMetadataOnlyChange(file, next, "single_subject", { school: "変更校" }, false)).toBe(false);
  });
  it("does not bypass regeneration for dates, weekends, subjects or mode changes", () => {
    const { file, next } = fixture();
    for (const changed of [{ ...next, startDate: "2026-10-27" }, { ...next, hasSaturday: true }, { ...next, subjectSchedule: { Mon: { 1: "音楽" } } }]) {
      expect(isSchoolMetadataOnlyChange(file, changed, "single_subject", { school: "変更校" }, true)).toBe(false);
      expect(() => patchSchoolMetadata(file, 0, changed, {})).toThrow();
    }
    expect(isSchoolMetadataOnlyChange(file, next, "homeroom", { school: "変更校" }, true)).toBe(false);
  });
  it("compares unused weekdays, A/B schedules, manual patterns and both homeroom layers", () => {
    const { next } = fixture();
    for (const changed of [
      { ...next, baseSchedule: { ...next.baseSchedule, Sun: { 1: "5年2組" } } },
      { ...next, baseSchedules: [{ label: "A", schedule: {} }, { label: "B", schedule: {} }] },
      { ...next, weekPatternOverrides: { "2026-11-02": 1 } },
      { ...next, homeroomSubjectSchedule: { Mon: { 1: "音楽" } } },
      { ...next, homeroomTeacherSchedule: { Mon: { 1: "架空教員" } } },
    ]) expect(sameScheduleSettings(next, changed)).toBe(false);
  });
  it("keeps original templates intact when normalizing metadata fields", () => {
    const { file, next } = fixture();
    const updated = patchSchoolMetadata(file, 0, { ...next, semesterNumber: 3, schoolType: "junior" }, { school: "" });
    expect(updated.semester!.baseSchedule).toBe(file.semester.baseSchedule);
    expect(updated.semester!.subjectSchedule).toBe(file.semester.subjectSchedule);
    expect(updated.semester!.semesterNumber).toBe(3);
    expect(updated.semesters![0].semester).toBe(updated.semester);
    expect(updated.meta.school).toBe("");
  });
});
