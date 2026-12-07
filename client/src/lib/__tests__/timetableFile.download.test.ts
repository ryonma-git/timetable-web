import { describe, expect, it, vi } from "vitest";
import { isTimetableFileName, uniqueTimetableDownloadName } from "../timetableFile";

describe("timetable downloads and duplicate browser names", () => {
  it("accepts the two Safari duplicate names while rejecting unrelated files", () => {
    expect(isTimetableFileName("時間割-62.timetable-2")).toBe(true);
    expect(isTimetableFileName("時間割-62.timetable-3")).toBe(true);
    expect(isTimetableFileName("時間割.timetable")).toBe(true);
    expect(isTimetableFileName("notes.json")).toBe(false);
  });

  it("advances the document number across saves and page reloads", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    });
    try {
      const first = uniqueTimetableDownloadName("時間割-62.timetable-2");
      const second = uniqueTimetableDownloadName("時間割-62.timetable-2");
      expect(first).toBe("時間割-63.timetable");
      expect(second).toBe("時間割-64.timetable");

      vi.resetModules(); // a page reload clears the in-memory counter
      const reloaded = await import("../timetableFile");
      expect(reloaded.uniqueTimetableDownloadName("時間割-62-recovered-3.timetable")).toBe("時間割-65.timetable");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
