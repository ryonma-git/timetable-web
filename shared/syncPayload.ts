import type { TimetableFile } from "../client/src/lib/timetableFile";

// Shared structural contract for incoming and outgoing snapshots.
export function validateSnapshotPayload(p: unknown): { ok: true } | { ok: false; reason: string } {
  if (!p || typeof p !== "object") return { ok: false, reason: "データが空です" };
  const f = p as Partial<TimetableFile> & { semesters?: unknown };
  if (typeof f.format !== "string" || !f.format.startsWith("timetable-app/")) {
    return { ok: false, reason: "時間割ファイルの形式ではありません" };
  }
  if (!f.meta || typeof f.meta !== "object" || typeof f.meta.title !== "string") return { ok: false, reason: "meta がありません" };
  if (!Array.isArray(f.base) || (f.ops !== undefined && !Array.isArray(f.ops))) {
    return { ok: false, reason: "時間割の中身（base / semesters）がありません" };
  }
  const validBase = (value: unknown): boolean => Array.isArray(value) && value.every(entry =>
    entry && typeof entry.date === "string" && Array.isArray(entry.periods) && entry.periods.every((slot: unknown) => slot && typeof slot === "object"));
  const validOps = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every(op =>
    op && typeof op.op === "string" && typeof op.date === "string"));
  if (!validBase(f.base) || !validOps(f.ops)) return { ok: false, reason: "時間割のコマ・変更履歴が正しくありません" };
  if (f.semesters !== undefined && (!Array.isArray(f.semesters) || !f.semesters.every(s =>
    s && typeof s.semester === "object" && s.semester && validBase(s.base) && validOps(s.ops)))) {
    return { ok: false, reason: "学期のデータが正しくありません" };
  }
  return { ok: true };
}

