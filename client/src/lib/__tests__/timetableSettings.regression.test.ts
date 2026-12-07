import { describe, expect, it } from "vitest";
import { applyOverrides, buildAddOp, buildMoveOps, calcClassStats, calcSubjectStats, type OverrideOp } from "../timetable";
import { createNewTimetableFile, deserializeTimetableFile, generateBaseEntries, serializeTimetableFile, type SemesterMeta, type TimetableFile } from "../timetableFile";
import { rebuildSemesterSchedule, resizeWeekCycle } from "../timetableSettings";
import { activateTimetableSemester, buildTimetableSnapshot, normalizeActiveSemester, removeTimetableSemester, patchTimetablePeriodTimes } from "../timetableSnapshot";

const semester: SemesterMeta = {
  semesterNumber: 2, startDate: "2026-10-26", endDate: "2026-11-13", hasSaturday: false, hasSunday: false,
  baseSchedule: { Mon: { 1: "5年1組", 2: null, 3: null } },
  subjectSchedule: { Mon: { 1: "英語", 2: "国語", 3: null } },
};
const baseFor = (meta = semester) => generateBaseEntries(meta.startDate, meta.endDate, meta);
const slot = (entries: ReturnType<typeof baseFor>, date: string, period: number) => entries.find(e => e.date === date)!.periods.find(p => p.period === period)!;
const changedSemester = (): SemesterMeta => ({
  ...semester, baseSchedule: { Mon: { 1: null, 2: null, 3: "5年2組" } },
  subjectSchedule: { Mon: { 1: null, 2: null, 3: "英語" } },
});

describe("11月2日以降の基本時間割更新", () => {
  it("クラスと教科のみの旧コマを消し、適用前の授業は残す", () => {
    const old = baseFor();
    const result = rebuildSemesterSchedule(old, [], changedSemester(), { applyFrom: "2026-11-02" });
    expect(slot(result.effective, "2026-10-26", 1)).toEqual(slot(old, "2026-10-26", 1));
    expect(slot(result.effective, "2026-10-26", 2).subject).toBe("国語");
    for (const date of ["2026-11-02", "2026-11-09"]) {
      expect(slot(result.effective, date, 1).class).toBeNull();
      expect(slot(result.effective, date, 1).subject ?? null).toBeNull();
      expect(slot(result.effective, date, 2).subject ?? null).toBeNull();
      expect(slot(result.effective, date, 3)).toMatchObject({ class: "5年2組", subject: "英語" });
    }
    expect(calcSubjectStats(result.effective, "2026-10-28").find(s => s.subject === "国語")?.totalPeriods).toBe(1);
    expect(calcClassStats(result.effective, "2026-10-28").find(s => s.class === "5年2組")?.remainingPeriods).toBe(2);
    expect(result.changedSlots).toBe(6);
  });

  it("教科だけを後から修正しても適用前のコマと集計を保持する", () => {
    const first = rebuildSemesterSchedule(baseFor(), [], { ...semester, baseSchedule: changedSemester().baseSchedule }, { applyFrom: "2026-11-02" });
    const second = rebuildSemesterSchedule(first.base, first.ops, changedSemester(), { applyFrom: "2026-11-02" });
    expect(slot(second.effective, "2026-11-02", 2).subject ?? null).toBeNull();
    expect(slot(second.effective, "2026-10-26", 2).subject).toBe("国語");
    expect(calcSubjectStats(second.effective, "2026-11-13").reduce((n, s) => n + s.totalPeriods, 0)).toBe(4);
  });

  it("クラスなしの教科を意図的に設定した場合は表示・教科集計に残る", () => {
    const result = rebuildSemesterSchedule(baseFor(), [], semester, { applyFrom: "2026-11-02" });
    expect(slot(result.effective, "2026-11-02", 2)).toMatchObject({ class: null, subject: "国語" });
    expect(calcSubjectStats(result.effective, "2026-11-13").find(s => s.subject === "国語")?.totalPeriods).toBe(3);
    expect(calcClassStats(result.effective, "2026-11-13").reduce((n, s) => n + s.totalPeriods, 0)).toBe(3);
  });

  it("個別変更の保持は明示でき、削除しても過去・行事・日付メモは消さない", () => {
    const ops: OverrideOp[] = [
      { op: "set_period_class", date: "2026-10-26", period: 2, class: null, subject: "過去の変更" },
      { op: "set_period_class", date: "2026-11-02", period: 2, class: null, subject: "個別の授業" },
      { op: "add_day_event", date: "2026-11-02", event: { id: "event", title: "学校行事" } },
      { op: "set_day_reason", date: "2026-11-02", reason: "日程メモ" },
    ];
    const kept = rebuildSemesterSchedule(baseFor(), ops, changedSemester(), { applyFrom: "2026-11-02", keepOverrides: true });
    expect(slot(kept.effective, "2026-11-02", 2).subject).toBe("個別の授業");
    const replaced = rebuildSemesterSchedule(baseFor(), ops, changedSemester(), { applyFrom: "2026-11-02", keepOverrides: false });
    expect(slot(replaced.effective, "2026-11-02", 2).subject ?? null).toBeNull();
    expect(slot(replaced.effective, "2026-10-26", 2).subject).toBe("過去の変更");
    expect(replaced.effective.find(e => e.date === "2026-11-02")).toMatchObject({ dayReason: "日程メモ", dayEvents: [{ id: "event", title: "学校行事" }] });
    expect(replaced.removedOverrides).toBe(1);
  });

  it("個別変更の保持を省略したときも勝手に削除しない", () => {
    const ops: OverrideOp[] = [{ op: "clear_period_class", date: "2026-11-02", period: 1 }];
    expect(rebuildSemesterSchedule(baseFor(), ops, semester, { applyFrom: "2026-11-02" }).ops).toEqual(ops);
  });

  it("基本データに入っている行事・日付メモと第二レイヤーも保持する", () => {
    const original = baseFor();
    original.find(e => e.date === "2026-11-02")!.dayEvents = [{ id: "base-event", title: "行事" }];
    const meta = { ...changedSemester(), homeroomSubjectSchedule: { Mon: { 2: "音楽" } }, homeroomTeacherSchedule: { Mon: { 2: "専科" } } };
    const result = rebuildSemesterSchedule(original, [], meta, { applyFrom: "2026-11-02" });
    expect(result.base.find(e => e.date === "2026-11-02")!.dayEvents).toEqual([{ id: "base-event", title: "行事" }]);
    expect(slot(result.base, "2026-11-02", 2)).toMatchObject({ homeroomSubject: "音楽", homeroomTeacher: "専科" });
  });

  it("A/B週の途中適用で週サイクルをリセットしない", () => {
    const rotation: SemesterMeta = { ...semester, baseSchedule: undefined, subjectSchedule: undefined,
      baseSchedules: [
        { label: "A週", schedule: { Mon: { 1: "5年1組" } }, subjectSchedule: { Mon: { 1: "A教科" } } },
        { label: "B週", schedule: { Mon: { 1: "5年2組" } }, subjectSchedule: { Mon: { 1: "B教科" } } },
      ] };
    const result = rebuildSemesterSchedule(baseFor(rotation), [], rotation, { applyFrom: "2026-11-02" });
    expect(slot(result.base, "2026-11-02", 1).subject).toBe("B教科");
    expect(slot(result.base, "2026-11-09", 1).subject).toBe("A教科");
  });

  it.each(["", "2026-11-31", "2026-10-25", "2026-11-14"])("不正・範囲外の適用日 %s を拒否する", applyFrom => {
    expect(() => rebuildSemesterSchedule(baseFor(), [], semester, { applyFrom })).toThrow();
  });

  it("境界日を含み、入力データを変更しない", () => {
    const base = baseFor(); const before = JSON.stringify(base);
    rebuildSemesterSchedule(base, [], changedSemester(), { applyFrom: "2026-11-02" });
    expect(JSON.stringify(base)).toBe(before);
  });
});

function fileWithTwoSemesters(): TimetableFile {
  const file = createNewTimetableFile("確認用");
  const first = { ...semester, semesterNumber: 1 as const, startDate: "2026-04-06", endDate: "2026-04-10" };
  return { ...file, semester, base: baseFor(), ops: [], activeSemesterIndex: 1,
    semesters: [{ semester: first, base: baseFor(first), ops: [], teachingPlans: [] }, { semester, base: baseFor(), ops: [], teachingPlans: [] }] };
}

describe("保存・学期切替・年間集計の同じ最新データ", () => {
  it("保存前の同数編集を上下両方のopsへ反映する", () => {
    const file = fileWithTwoSemesters();
    file.ops = [{ op: "set_period_class", date: "2026-11-02", period: 1, class: "5年1組", subject: "古い教科" }];
    const newOps: OverrideOp[] = [{ op: "set_period_class", date: "2026-11-02", period: 1, class: "5年2組", subject: "新しい教科" }];
    const snapshot = buildTimetableSnapshot(file, { base: file.base, ops: newOps, activeSemesterIndex: 1 }, "2026-10-28T12:00:00Z");
    expect(snapshot.ops).toEqual(newOps);
    expect(snapshot.semesters![1].ops).toEqual(newOps);
    expect(snapshot.semesters![0]).toBe(file.semesters![0]);
    expect(snapshot.meta.updatedAt).toBe("2026-10-28T12:00:00Z");
    expect(file.ops[0].subject).toBe("古い教科");
  });

  it("Undo後の空opsを保存し、再読込しても戻らない", () => {
    const file = fileWithTwoSemesters(); file.ops = [buildAddOp("2026-11-02", 2, "6年1組")];
    const snapshot = buildTimetableSnapshot(file, { base: file.base, ops: [], activeSemesterIndex: 1 });
    const loaded = deserializeTimetableFile(serializeTimetableFile(snapshot)).file;
    expect(loaded.ops).toEqual([]); expect(loaded.semesters![1].ops).toEqual([]);
    expect(loaded.activeSemesterIndex).toBe(1);
  });

  it("旧ファイルの学期indexがずれていても表示中の学期と未保存編集を保全する", () => {
    const file = fileWithTwoSemesters(); file.activeSemesterIndex = 0;
    file.ops = [buildAddOp("2026-11-02", 2, "6年1組")];
    const loaded = normalizeActiveSemester(file);
    expect(loaded.activeSemesterIndex).toBe(1);
    expect(loaded.semesters![1].ops).toEqual(file.ops);
    expect(loaded.semesters![0].ops).toEqual([]);
  });

  it("切替前の編集が年間集計に入り、戻っても消えない", () => {
    const file = fileWithTwoSemesters();
    const snapshot = buildTimetableSnapshot(file, { base: file.base, ops: [buildAddOp("2026-11-02", 2, "6年1組", undefined, "体育")], activeSemesterIndex: 1 });
    const switched = activateTimetableSemester(snapshot, 0);
    const restored = activateTimetableSemester(switched, 1);
    expect(restored.ops).toEqual(snapshot.ops);
    const stats = calcClassStats(applyOverrides(switched.semesters![1].base, switched.semesters![1].ops).effective, "2026-11-13");
    expect(stats.find(s => s.class === "6年1組")?.totalPeriods).toBe(1);
  });

  it.each([0, 1])("学期%d削除後は残った学期の内容・indexをそろえる", index => {
    const file = fileWithTwoSemesters();
    const removed = removeTimetableSemester(file, index);
    expect(removed.semesters).toHaveLength(1);
    expect(removed.activeSemesterIndex).toBe(0);
    expect(removed.semester).toEqual(file.semesters![1 - index].semester);
    expect(removed.base).toEqual(file.semesters![1 - index].base);
  });

  it("シリアライズするだけで編集日時を新しくしない", () => {
    const file = fileWithTwoSemesters(); file.meta.updatedAt = "2026-10-01T00:00:00Z";
    expect(JSON.parse(serializeTimetableFile(file)).meta.updatedAt).toBe(file.meta.updatedAt);
  });

  it.each(["null", "[]", "{}", '{"format":"timetable-app/v1","base":[]}'])("壊れたファイル%sを利用者向けエラーで拒否する", value => {
    expect(() => deserializeTimetableFile(value)).toThrow(/時間割/);
  });
});

describe("教科の消去・移動と集計", () => {
  it("追加の教科nullは解除、undefinedは元の教科の保持を意味する", () => {
    const base = baseFor();
    expect(slot(applyOverrides(base, [buildAddOp("2026-11-02", 2, "5年1組", undefined, null)]).effective, "2026-11-02", 2).subject).toBeNull();
    expect(slot(applyOverrides(base, [buildAddOp("2026-11-02", 2, "5年1組")]).effective, "2026-11-02", 2).subject).toBe("国語");
  });

  it("教科なしの授業を移動しても移動先の古い教科を引き継がない", () => {
    const base = baseFor(); slot(base, "2026-11-02", 1).subject = null;
    const moved = applyOverrides(base, buildMoveOps("2026-11-02", 1, "5年1組", "2026-11-02", 2, null)).effective;
    expect(slot(moved, "2026-11-02", 1).subject).toBeNull();
    expect(slot(moved, "2026-11-02", 2).subject).toBeNull();
    expect(slot(moved, "2026-11-02", 2).class).toBe("5年1組");
  });
});


describe("週数変更のデータ保全", () => {
  it("単週を2週にしても両週のクラス・教科を引き継ぎ別オブジェクトにする", () => {
    const result = resizeWeekCycle(semester, 2);
    expect(result.baseSchedules!.map(s => s.schedule)).toEqual([semester.baseSchedule, semester.baseSchedule]);
    expect(result.baseSchedules!.map(s => s.subjectSchedule)).toEqual([semester.subjectSchedule, semester.subjectSchedule]);
    expect(result.baseSchedules![0].schedule).not.toBe(result.baseSchedules![1].schedule);
    expect(slot(baseFor(result), "2026-11-02", 2).subject).toBe("国語");
  });
  it("A/Bの既存設定を保持し、単週に戻すとA週のクラス・教科を使う", () => {
    const two = resizeWeekCycle(semester, 2);
    two.baseSchedules![1].subjectSchedule!.Mon[2] = "算数";
    const three = resizeWeekCycle(two, 3);
    expect(three.baseSchedules![1].subjectSchedule!.Mon[2]).toBe("算数");
    const single = resizeWeekCycle(three, 1);
    expect(single.subjectSchedule!.Mon[2]).toBe("国語");
    expect(single.baseSchedules).toBeUndefined();
  });
  it("理由のみの変更解除も変更コマ数に反映する", () => {
    const ops: OverrideOp[] = [{ op: "set_period_class", date: "2026-11-02", period: 1, class: "5年1組", reason: "振替" }];
    expect(rebuildSemesterSchedule(baseFor(), ops, semester, { keepOverrides: false }).changedSlots).toBe(1);
  });
  it.each([null, "bad", [null], [{ semester: null }]])("壊れた学期データを説明付きで拒否する: %j", semesters => {
    expect(() => deserializeTimetableFile(JSON.stringify({ format: "timetable-app/v1", meta: { title: "検証" }, base: [], semesters }))).toThrow("学期データ");
  });
});


it("時刻変更は11月以前の時間割と個別変更を再生成しない", () => {
  const split = rebuildSemesterSchedule(baseFor(), [], changedSemester(), { applyFrom: "2026-11-02" });
  const file = { ...createNewTimetableFile("時間検証"), semester: changedSemester(), base: split.base, ops: split.ops };
  const result = patchTimetablePeriodTimes(file, 0, { periodTimes: { 1: { start: "08:45", end: "09:30" } } });
  expect(result.base).toBe(file.base);
  expect(result.ops).toBe(file.ops);
  expect(slot(result.base, "2026-10-26", 2).subject).toBe("国語");
  expect(slot(result.base, "2026-11-02", 2).subject ?? null).toBeNull();
  expect(result.semester!.periodTimes![1].start).toBe("08:45");
});
