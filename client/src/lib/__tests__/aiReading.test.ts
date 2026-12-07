import { describe, expect, it } from "vitest";
import {
  checkScheduleOp,
  mergePeriodReading,
  readPeriodTimes,
  readWeekdays,
  weekReadingOps,
} from "../aiReading";

describe("document reading imports", () => {
  it("schedules only recognized classes in the chosen week, preserving blank cells", () => {
    const cells = readWeekdays(
      { Mon: { 1: "１年１組", 2: null }, Sun: { 6: "１年１組" } },
      ["1年1組"]
    );
    expect(weekReadingOps(cells, "2026-11-18")).toEqual([
      {
        op: "set_period_class",
        date: "2026-11-16",
        period: 1,
        class: "1年1組",
      },
      {
        op: "set_period_class",
        date: "2026-11-22",
        period: 6,
        class: "1年1組",
      },
    ]);
    expect(
      weekReadingOps({ Tue: { 3: "音楽" } }, "2026-11-18", "2年1組")[0]
    ).toMatchObject({ subject: "音楽", class: "2年1組" });
    expect(() =>
      readWeekdays({ Mon: { 1: "未知のクラス" } }, ["1年1組"])
    ).toThrow();
    expect(() => readWeekdays({ Tue: { 1: null } })).toThrow();
  });
  it("normalizes weekday case and changes only supplied times", () => {
    const first = { start: "08:45", end: "09:30" },
      second = { start: "09:45", end: "10:30" };
    const result = mergePeriodReading(
      {
        periodTimesByDay: { Mon: { 1: second, 2: second } },
        periodTimes: { 2: second },
      },
      readPeriodTimes({
        mode: "by_day",
        shared: { 1: first },
        by_day: { Tue: { 1: second } },
      })
    );
    expect(result).toEqual({
      periodTimes: { 1: first, 2: second },
      periodTimesByDay: { mon: { 2: second }, tue: { 1: second } },
    });
    expect(() =>
      readPeriodTimes({ shared: { 1: { start: "HH:MM", end: "HH:MM" } } })
    ).toThrow();
    expect(() =>
      readPeriodTimes({ shared: { 1: { start: "09:50", end: "09:10" } } })
    ).toThrow();
  });
  it("restricts schedule proposals to the operations offered in the dialog", () => {
    expect(() =>
      checkScheduleOp({
        op: "remove_day_event",
        date: "2026-11-18",
        event_id: "keep",
      })
    ).toThrow();
    expect(() =>
      checkScheduleOp({
        op: "set_day_reason",
        date: "2026-02-30",
        reason: "test",
      })
    ).toThrow();
  });
});
