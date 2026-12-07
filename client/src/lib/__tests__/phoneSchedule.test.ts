import { describe, expect, it } from "vitest";
import { buildPhoneSchedule, parsePhoneAutosave } from "../phoneSchedule";
import { createNewTimetableFile, generateBaseEntries, type SemesterMeta, type TimetableFile } from "../timetableFile";

const now = new Date("2026-12-06T15:00:00Z"); // Monday, midnight JST
const monday = "2026-12-07";
const term: SemesterMeta = {
  semesterNumber: 2, startDate: monday, endDate: "2026-12-25", hasSaturday: false, hasSunday: false,
  baseSchedules: [
    { label: "A週", schedule: { Mon: { 1: "5年1組", 2: "5年2組" } }, subjectSchedule: { Mon: { 1: "英語" } } },
    { label: "B週", schedule: { Mon: { 1: "6年1組" } } },
  ],
  periodTimes: { 1: { start: "08:30", end: "09:15" }, 2: { start: "09:25", end: "10:10" } },
  periodTimesByDay: { mon: { 1: { start: "08:45", end: "09:30" } } },
};
const rows = (meta: SemesterMeta) => generateBaseEntries(meta.startDate, meta.endDate, meta);
function sample(semester = term): TimetableFile {
  return {
    ...createNewTimetableFile("非公開のタイトル", "非公開の学校"),
    semester, base: rows(semester), subjects: [{ name: "英語", color: "#098765" }],
  };
}
const get = (file: TimetableFile, date = monday) => buildPhoneSchedule(file, now).days.find(day => day.date === date)!;

describe("iPhone用の閲覧データ", () => {
  it("日本の午前0時に日付が変わり、空の日を含む前後の期間を網羅する", () => {
    const file = sample();
    const { days, schema, updatedAt } = buildPhoneSchedule(file, now);
    expect(schema).toBe(1);
    expect(updatedAt).toBe(file.meta.updatedAt);
    expect(days).toHaveLength(71);
    expect(days[0]).toEqual({ date: "2026-11-23", label: "", lessons: [] });
    expect(days[14].date).toBe(monday);
    expect(days.at(-1)?.date).toBe("2027-02-01");
    expect(buildPhoneSchedule(file, new Date(+now - 1)).days[14].date).toBe("2026-12-06");
    expect(get(file, "2026-12-13")).toEqual({ date: "2026-12-13", label: "", lessons: [] });
  });

  it("曜日別時程を優先し、クラスだけの授業、週の切り替え、手動指定も反映する", () => {
    const file = sample({ ...term, weekPatternOverrides: { "2026-12-21": 1 } });
    expect(get(file)).toEqual({
      date: monday, label: "A週",
      lessons: [
        { period: 1, start: "08:45", end: "09:30", subject: "英語", place: "5年1組", color: "#098765" },
        { period: 2, start: "09:25", end: "10:10", subject: "5年2組", place: "", color: expect.stringMatching(/^#[0-9a-f]{6}$/i) },
      ],
    });
    for (const date of ["2026-12-14", "2026-12-21"]) {
      expect(get(file, date)).toMatchObject({ label: "B週", lessons: [{ subject: "6年1組" }] });
    }
  });

  it("元の時間割を変更せず、休講・変更・教科だけの授業・行事を反映し、備考を除く", () => {
    const file = sample();
    file.base[0].periods[0].homeroomTeacher = "非公開の教員名";
    file.base[0].periods[0].reason = "非公開の備考";
    file.ops = [
      { op: "clear_period_class", date: monday, period: 2 },
      { op: "set_period_class", date: monday, period: 3, class: null, subject: "図工", reason: "非公開の理由" },
      { op: "set_day_reason", date: monday, reason: "非公開のメモ" },
      { op: "add_day_event", date: monday, event: { id: "1", title: "全校集会", notes: "非公開の行事備考" } },
    ];
    const original = JSON.stringify(file);
    expect(get(file)).toMatchObject({
      label: "A週 ・ 全校集会",
      lessons: [{ period: 1 }, { period: 3, subject: "図工", place: "", start: "", end: "" }],
    });
    expect(JSON.stringify(buildPhoneSchedule(file, now))).not.toContain("非公開");
    expect(JSON.stringify(file)).toBe(original);
  });

  it("文字列・オブジェクト双方の休校日で通常の授業を抑制する", () => {
    const file = sample();
    const raw = JSON.parse(JSON.stringify(file));
    raw.semester.holidays = [monday, { date: "2026-12-14", name: "振替休日" }, { date: "2026-12-19", name: "開校記念日" }];
    expect(get(raw)).toMatchObject({ label: "A週 ・ 休校日", lessons: [] });
    expect(get(raw, "2026-12-14")).toMatchObject({ label: "B週 ・ 振替休日", lessons: [] });
    expect(get(raw, "2026-12-19").label).toContain("開校記念日");
  });

  it("旧版の古い学期番号を補正し、日付をまたいで次学期とその時程を表示する", () => {
    const file = sample();
    const next: SemesterMeta = {
      semesterNumber: 3, startDate: "2027-01-11", endDate: "2027-03-25", hasSaturday: false, hasSunday: false,
      baseSchedule: { Mon: { 1: "3年3組" } }, periodTimes: { 1: { start: "09:15", end: "10:00" } },
    };
    file.semesters = [{ semester: term, base: file.base, ops: [] }, { semester: next, base: rows(next), ops: [] }];
    file.activeSemesterIndex = 1;
    file.ops = [{ op: "set_period_class", date: monday, period: 1, class: "5年3組", subject: "国語" }];
    expect(get(file).lessons[0]).toMatchObject({ subject: "国語", place: "5年3組" });
    expect(get(file, "2027-01-11").lessons[0]).toMatchObject({ start: "09:15", end: "10:00", subject: "3年3組" });
    expect(get(file, "2027-01-04").lessons).toEqual([]);
  });

  it("学期メタデータのない旧版でも同時限の授業を落とさず、時限順に並べる", () => {
    const file = sample();
    delete file.semester;
    file.base[0].periods = [{ period: 2, class: "2年1組" }, { period: 1, class: "1年1組" }, { period: 1, class: "1年2組" }];
    expect(get(file).lessons.map(item => item.subject)).toEqual(["1年1組", "1年2組", "2年1組"]);
  });

  it("自動保存と復元コピーのみを読み取り、不正な形式では送信データを作らない", () => {
    const raw = JSON.stringify(sample());
    expect(parsePhoneAutosave(raw)).toEqual(parsePhoneAutosave(JSON.stringify({ data: raw })));
    for (const bad of ["null", "{}", "broken", '{"format":"timetable-app/v1","meta":{},"base":{}}']) {
      expect(() => parsePhoneAutosave(bad)).toThrow();
    }
  });
});
