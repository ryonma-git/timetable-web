import { describe, expect, it } from "vitest";
import { baseCellSelection, editBaseCell, EMPTY_BASE_CELL, SUBJECT_ONLY_BASE_CELL, timetableShortcut } from "../editorUi";

describe("basic timetable editing", () => {
  it("clears a residual subject when an occupied cell is explicitly made empty", () => {
    expect(editBaseCell(EMPTY_BASE_CELL, "音楽")).toEqual({ className: null, subject: null });
  });
  it("distinguishes an intentional subject-only cell and preserves it when removing only the class", () => {
    expect(baseCellSelection(null, "音楽")).toBe(SUBJECT_ONLY_BASE_CELL);
    expect(baseCellSelection(null, null)).toBe(EMPTY_BASE_CELL);
    expect(editBaseCell(SUBJECT_ONLY_BASE_CELL, "音楽")).toEqual({ className: null, subject: "音楽" });
  });
  it("keeps the subject when changing the assigned class", () => {
    expect(editBaseCell("2年1組", "音楽")).toEqual({ className: "2年1組", subject: "音楽" });
  });
});

describe("global timetable shortcuts", () => {
  it("dispatches only redo for Shift+Command+Z, including uppercase browser keys", () => {
    expect(timetableShortcut("Z", true, true, false)).toBe("redo");
    expect(timetableShortcut("z", true, true, false)).toBe("redo");
    expect(timetableShortcut("z", true, false, false)).toBe("undo");
  });
  it("keeps text field undo native while preserving the save shortcut", () => {
    expect(timetableShortcut("z", true, false, true)).toBeNull();
    expect(timetableShortcut("y", true, false, true)).toBeNull();
    expect(timetableShortcut("S", true, false, true)).toBe("save");
    expect(timetableShortcut("s", false, false, false)).toBeNull();
  });
});
