export const EMPTY_BASE_CELL = "__empty__";
export const SUBJECT_ONLY_BASE_CELL = "__subject_only__";

/** An empty period and an intentional subject-only period are different choices. */
export function baseCellSelection(className: string | null, subject: string | null): string {
  return className ?? (subject ? SUBJECT_ONLY_BASE_CELL : EMPTY_BASE_CELL);
}

export function editBaseCell(selection: string, previousSubject: string | null) {
  if (selection === EMPTY_BASE_CELL) return { className: null, subject: null };
  if (selection === SUBJECT_ONLY_BASE_CELL) return { className: null, subject: previousSubject };
  return { className: selection, subject: previousSubject };
}

export function timetableShortcut(key: string, modified: boolean, shift: boolean, editingText: boolean) {
  if (!modified) return null;
  const normalized = key.toLowerCase();
  if (normalized === "s") return "save";
  if (editingText) return null;
  if (normalized === "y" || (shift && normalized === "z")) return "redo";
  if (normalized === "z") return "undo";
  return null;
}
