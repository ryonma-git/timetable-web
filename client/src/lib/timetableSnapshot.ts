import type { OverrideOp, TimetableEntry } from "./timetable";
import type { SemesterMeta, TimetableFile } from "./timetableFile";

/** One consistent document for downloads, autosave, statistics and both sync paths. */
export function buildTimetableSnapshot(
  file: TimetableFile,
  live: { base: TimetableEntry[]; ops: OverrideOp[]; activeSemesterIndex: number },
  updatedAt = file.meta.updatedAt,
): TimetableFile {
  const hasSemesters = !!file.semesters?.length;
  const index = hasSemesters
    ? Math.max(0, Math.min(live.activeSemesterIndex, file.semesters!.length - 1))
    : 0;
  const semester = file.semester ?? file.semesters?.[index]?.semester;
  return {
    ...file,
    base: live.base,
    ops: live.ops,
    semester,
    activeSemesterIndex: index,
    ...(hasSemesters ? {
      semesters: file.semesters!.map((item, i) => i === index
        ? { ...item, semester: semester ?? item.semester, base: live.base, ops: live.ops }
        : item),
    } : {}),
    meta: { ...file.meta, updatedAt },
  };
}

/** Older builds saved the visible semester at the top level but left its index stale. */
export function normalizeActiveSemester(file: TimetableFile): TimetableFile {
  if (!file.semesters?.length) return { ...file, activeSemesterIndex: 0 };
  const top = file.semester;
  const matching = top ? file.semesters.findIndex(({ semester }) =>
    semester.startDate === top.startDate && semester.endDate === top.endDate &&
    semester.semesterNumber === top.semesterNumber) : -1;
  const index = matching >= 0 ? matching
    : Math.max(0, Math.min(file.activeSemesterIndex ?? 0, file.semesters.length - 1));
  const active = file.semesters[index];
  const source = matching >= 0 ? file : { ...file, semester: active.semester, base: active.base, ops: active.ops ?? [] };
  return buildTimetableSnapshot(source, { base: source.base, ops: source.ops ?? [], activeSemesterIndex: index });
}

export function activateTimetableSemester(file: TimetableFile, index: number): TimetableFile {
  const target = file.semesters?.[index];
  if (!target) throw new Error("切り替え先の学期が見つかりません。");
  return { ...file, semester: target.semester, base: target.base, ops: target.ops ?? [], activeSemesterIndex: index };
}

export function removeTimetableSemester(file: TimetableFile, index: number): TimetableFile {
  if (!file.semesters || file.semesters.length <= 1 || !file.semesters[index]) return file;
  const active = file.activeSemesterIndex ?? 0;
  const semesters = file.semesters.filter((_, i) => i !== index);
  const nextIndex = index < active ? active - 1 : Math.min(active, semesters.length - 1);
  return activateTimetableSemester({ ...file, semesters }, nextIndex);
}

export function patchTimetablePeriodTimes(file: TimetableFile, index: number, patch: Pick<SemesterMeta, "periodTimes" | "periodTimesByDay">): TimetableFile {
  const semester = file.semester ?? file.semesters?.[index]?.semester;
  if (!semester) return file;
  const updated = { ...semester, ...patch };
  return { ...file, semester: updated,
    semesters: file.semesters?.map((item, i) => i === index ? { ...item, semester: updated } : item),
    meta: { ...file.meta, updatedAt: new Date().toISOString() } };
}
