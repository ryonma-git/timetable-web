import { describe, expect, it } from "vitest";
import { createSyntheticSample, type SampleKind } from "../sampleTimetable";
import { deserializeTimetableFile } from "../timetableFile";

describe("public fictional examples", () => {
  it.each(["homeroom", "single", "multi", "senka", "ab_week"] as SampleKind[])("keeps %s semesters, dates, and active data consistent after a year change", kind => {
    const file = createSyntheticSample(kind, new Date("2027-11-17T12:00:00+09:00"));
    expect(file.semesters).toHaveLength(3);
    expect(file.activeSemesterIndex).toBe(1);
    expect(file.semester).toEqual(file.semesters![1].semester);
    expect(file.base).toEqual(file.semesters![1].base);
    for (const part of file.semesters!) {
      expect(part.base.length).toBeGreaterThan(40);
      for (const entry of part.base) {
        expect(entry.date >= part.semester.startDate && entry.date <= part.semester.endDate).toBe(true);
        expect(entry.weekday).toBe(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(entry.date + "T12:00:00").getDay()]);
      }
      expect(part.ops.every(op => part.base.some(entry => entry.date === op.date))).toBe(true);
      if (kind === "ab_week") expect(part.semester.weekCycleStart).toBe(part.semester.startDate);
    }
    expect(() => deserializeTimetableFile(JSON.stringify(file))).not.toThrow();
    expect(file.meta.school).toBe("架空のサンプル小学校");
  });

  it("opens the next term in August and the following calendar year in January", () => {
    expect(createSyntheticSample("homeroom", new Date(2027, 7, 15)).activeSemesterIndex).toBe(1);
    const january = createSyntheticSample("homeroom", new Date(2028, 0, 15));
    expect(january.meta.year).toBe("2027年度");
    expect(january.activeSemesterIndex).toBe(2);
    expect(january.semester!.startDate).toBe("2028-01-08");
  });

  it("rebuilds A/B lessons from the target year's weekdays", () => {
    const file = createSyntheticSample("ab_week", new Date(2027, 3, 7));
    const monday = file.base.find(e => e.date === "2027-04-12")!;
    const tuesday = file.base.find(e => e.date === "2027-04-13")!;
    expect(monday.periods.every(slot => slot.class === null)).toBe(true);
    expect(tuesday.periods.every(slot => !!slot.class)).toBe(true);
    expect(file.semester!.weekCycleStart).toBe("2027-04-07");
  });
});
