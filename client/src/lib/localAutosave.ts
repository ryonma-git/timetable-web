export const LOCAL_SNAPSHOT_KEY = "timetable_autosave";
export const LOCAL_META_KEY = "timetable_autosave_meta";
export const LOCAL_RECOVERY_PREFIX = "timetable_local_recovery_v1:";

export interface LocalSaveMeta { title: string; filename: string; savedAt: string }
export interface LocalRecoveryCopy extends LocalSaveMeta { key: string; data: string }
export type LocalSaveResult = "saved" | "conflict";

/** One writer belongs to one explicitly opened document in one tab. */
export class LocalSnapshotWriter {
  private expected: string | null;
  private blocked = false;
  readonly recoveryKey: string;
  get hasConflict(): boolean { return this.blocked; }

  constructor(private storage: Storage, id = crypto.randomUUID()) {
    this.expected = storage.getItem(LOCAL_SNAPSHOT_KEY);
    this.recoveryKey = `${LOCAL_RECOVERY_PREFIX}${id}`;
  }

  observeExternalChange(value: string | null): boolean {
    if (value !== this.expected) this.blocked = true;
    return this.blocked;
  }

  preserve(data: string, meta: LocalSaveMeta): void {
    this.storage.setItem(this.recoveryKey, JSON.stringify({ ...meta, data }));
  }

  /** Must run inside the same origin's Web Lock when it is available. */
  save(data: string, meta: LocalSaveMeta, locked: boolean): LocalSaveResult {
    const existing = this.storage.getItem(LOCAL_SNAPSHOT_KEY);
    if (this.blocked || (existing !== this.expected && existing !== data)) {
      this.blocked = true;
      this.preserve(data, meta);
      return "conflict";
    }
    // Without Web Locks, two tabs can interleave get/set operations. Retain a
    // separate durable copy for each writer so neither version is lost.
    if (!locked) this.preserve(data, meta);
    this.storage.setItem(LOCAL_SNAPSHOT_KEY, data);
    this.expected = data;
    this.storage.setItem(LOCAL_META_KEY, JSON.stringify(meta));
    if (locked) this.storage.removeItem(this.recoveryKey);
    return "saved";
  }
}

export async function saveLocalSnapshot(
  writer: LocalSnapshotWriter, data: string, meta: LocalSaveMeta,
  stillCurrent: () => boolean = () => true,
): Promise<LocalSaveResult | null> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks) {
    return locks.request("timetable-autosave-v1", () => stillCurrent() ? writer.save(data, meta, true) : null);
  }
  return stillCurrent() ? writer.save(data, meta, false) : null;
}

export function listLocalRecoveryCopies(storage: Storage): LocalRecoveryCopy[] {
  const result: LocalRecoveryCopy[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(LOCAL_RECOVERY_PREFIX)) continue;
    try {
      const copy = JSON.parse(storage.getItem(key) ?? "null");
      if (typeof copy?.data === "string" && typeof copy?.savedAt === "string") {
        result.push({ key, data: copy.data, savedAt: copy.savedAt,
          title: typeof copy.title === "string" ? copy.title : "復元用コピー",
          filename: typeof copy.filename === "string" ? copy.filename : "" });
      }
    } catch { /* Preserve unknown/corrupt entries; do not delete user data. */ }
  }
  return result.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}
