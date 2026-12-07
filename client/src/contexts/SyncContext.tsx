// Sync state is separate from file-export status and local autosave status.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTimetable } from "./TimetableContext";
import { deserializeTimetableFile, type TimetableFile } from "@/lib/timetableFile";
import { getSyncConfig, setSyncConfig as persistConfig, bootstrapToken,
  pullSnapshot, pushSnapshot, syncStorageKey, SyncError, type SyncConfig } from "@/lib/timetableSync";
import { SyncEngine, type SyncStatus } from "@/lib/syncEngine";
export type { SyncState } from "@/lib/syncEngine";

interface SyncContextValue extends SyncStatus {
  config: SyncConfig;
  updateConfig: (patch: Partial<SyncConfig>) => void;
  autoConfigureFromLocal: () => Promise<string | null>;
  checkHealth: () => Promise<void>;
  pullNow: () => Promise<void>;
  pushNow: () => Promise<void>;
  retryNow: () => Promise<void>;
  resolveConflict: (choice: "local" | "remote") => Promise<boolean>;
  restoreLocal: (file: TimetableFile, filename?: string) => Promise<void>;
  downloadRecoveryCopies: () => void;
}
const Ctx = createContext<SyncContextValue | null>(null);
export const useSync = (): SyncContextValue => {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSync must be used within SyncProvider");
  return v;
};
const initialStatus: SyncStatus = { state: "idle", message: "同期を有効にすると接続を確認します", reachable: null,
  authenticated: null, serverVersion: 0, lastSyncedAt: null, hasPending: false, localPersisted: false, conflict: null, hasRecoveryCopies: false };

function readAutosave(): TimetableFile | null {
  try {
    const raw = localStorage.getItem("timetable_autosave");
    return raw ? deserializeTimetableFile(raw).file : null;
  } catch { return null; }
}

export function SyncProvider({ children }: { children: React.ReactNode }) {
  const { currentSnapshot, loadTimetableFile, localSaveConflict: localConflict } = useTimetable();
  const [config, setConfig] = useState<SyncConfig>(() => getSyncConfig());
  const [status, setStatus] = useState<SyncStatus>(initialStatus);
  const engineRef = useRef<SyncEngine | null>(null);
  const currentRef = useRef(currentSnapshot);
  const generation = useRef(0);

  // Update the engine before network continuations can acknowledge an older render.
  useLayoutEffect(() => {
    currentRef.current = currentSnapshot;
    if (localConflict) {
      generation.current++;
      engineRef.current?.dispose();
      engineRef.current = null;
      return;
    }
    if (currentSnapshot) engineRef.current?.setLocal(currentSnapshot);
  }, [currentSnapshot, localConflict]);

  useEffect(() => {
    const gen = ++generation.current;
    setStatus(initialStatus);
    if (!config.enabled) { engineRef.current = null; return; }
    if (localConflict) {
      setStatus({ ...initialStatus, state: "error", message: "他のタブとの保存競合を確認するまで、サーバーへの自動同期も停止しています。" });
      return;
    }
    const engine = new SyncEngine({
      storage: localStorage, key: syncStorageKey(config), initialLocal: readAutosave(),
      pull: () => pullSnapshot(config), push: (file, version) => pushSnapshot(file, version, config),
      apply: async file => {
        if (generation.current !== gen) return;
        let filename: string | undefined;
        try { filename = JSON.parse(localStorage.getItem("timetable_autosave_meta") ?? "null")?.filename; } catch { /* optional */ }
        await loadTimetableFile(file, filename, { acceptLocalRevision: false });
      },
      changed: next => { if (generation.current === gen) setStatus({ ...next }); },
    });
    engineRef.current = engine;
    if (currentRef.current) engine.setLocal(currentRef.current);
    setStatus({ ...engine.status });
    void engine.sync();
    return () => {
      generation.current++;
      engine.dispose();
      if (engineRef.current === engine) engineRef.current = null;
    };
  }, [config.enabled, config.accountId, config.serverUrl, config.token, config.device, loadTimetableFile, localConflict]);

  useEffect(() => {
    const refresh = () => {
      const next = getSyncConfig();
      if (JSON.stringify(next) === JSON.stringify(config)) return;
      generation.current++;
      engineRef.current?.dispose(); engineRef.current = null;
      setConfig(next);
    };
    window.addEventListener("timetable:sync-config", refresh);
    window.addEventListener("storage", refresh);
    return () => { window.removeEventListener("timetable:sync-config", refresh); window.removeEventListener("storage", refresh); };
  }, [config]);

  const updateConfig = useCallback((patch: Partial<SyncConfig>) => {
    // Invalidate old requests immediately, even before React commits the new config.
    const next = { ...getSyncConfig(), ...patch };
    const changedTarget = next.accountId !== config.accountId || next.serverUrl !== config.serverUrl || next.token !== config.token || next.enabled !== config.enabled;
    if (changedTarget) { generation.current++; engineRef.current?.dispose(); engineRef.current = null; }
    try { persistConfig(patch); setConfig(getSyncConfig()); }
    catch { setStatus(s => ({ ...s, state: "error", message: "設定を端末に保存できません。ブラウザの保存容量・設定を確認してください" })); }
  }, [config]);

  const autoConfigureFromLocal = useCallback(async () => {
    const cfg = getSyncConfig();
    const token = await bootstrapToken(cfg);
    const current = getSyncConfig();
    if (current.serverUrl !== cfg.serverUrl || current.token !== cfg.token) return null;
    if (token) updateConfig({ token });
    return token;
  }, [updateConfig]);

  // A diagnostic checks reachability AND authentication, without adopting remote data or a base revision.
  const checkHealth = useCallback(async () => {
    const cfg = getSyncConfig();
    const unchanged = () => {
      const current = getSyncConfig();
      return current.accountId === cfg.accountId && current.serverUrl === cfg.serverUrl && current.token === cfg.token;
    };
    setStatus(s => ({ ...s, state: "checking", message: "接続先と認証を確認しています" }));
    try {
      const remote = await pullSnapshot(cfg);
      if (!unchanged()) return;
      setStatus(s => ({ ...s, reachable: true, authenticated: true, serverVersion: remote?.version ?? 0,
        state: s.conflict ? "conflict" : s.hasPending ? "pending" : "idle",
        message: remote ? "接続・認証は正常です。「再試行」でデータの反映を確認できます" : "接続・認証は正常です。サーバにはまだデータがありません" }));
    } catch (error) {
      if (!unchanged()) return;
      const unauthorized = error instanceof SyncError && error.code === "unauthorized";
      const offline = error instanceof SyncError && ["offline", "timeout"].includes(error.code);
      setStatus(s => ({ ...s, state: offline ? "offline" : "error", reachable: !offline, authenticated: unauthorized ? false : null,
        message: unauthorized ? (cfg.accountId ? "同期を設定したGoogleアカウントでログインしてください" : "サーバには接続できましたが、トークンが一致しません。トークンを設定し直してください") : error instanceof Error ? error.message : "データの確認に失敗しました" }));
    }
  }, []);
  const retryNow = useCallback(async () => {
    if (localConflict) return;
    if (engineRef.current) await engineRef.current.sync();
    else await checkHealth();
  }, [checkHealth, localConflict]);
  const resolveConflict = useCallback(async (choice: "local" | "remote") => {
    const engine = engineRef.current;
    if (!engine) return false;
    await engine.resolve(choice);
    return !engine.status.conflict;
  }, []);
  const restoreLocal = useCallback(async (file: TimetableFile, filename?: string) => {
    await loadTimetableFile(file, filename);
    engineRef.current?.setLocal(file);
    await engineRef.current?.sync();
  }, [loadTimetableFile]);
  const downloadRecoveryCopies = useCallback(() => {
    const engine = engineRef.current;
    const copies = engine?.recoveryCopies ?? [];
    const current = engine?.status.conflict;
    const data = { format: "timetable-sync-recovery/v1", copies, ...(current ? { current } : {}) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = "timetable-sync-recovery.json"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, []);

  useEffect(() => {
    if (!config.enabled || localConflict || !status.hasPending || status.conflict) return;
    const id = setTimeout(() => void retryNow(), 1200);
    return () => clearTimeout(id);
  }, [currentSnapshot, config.enabled, localConflict, status.hasPending, status.conflict, retryNow]);

  useEffect(() => {
    if (!config.enabled || localConflict) return;
    const resume = () => void retryNow();
    const visibility = () => {
      // Pending data has already been saved to the durable journal on every edit.
      if (document.visibilityState === "visible" || engineRef.current?.status.hasPending) resume();
    };
    const interval = setInterval(() => { if (document.visibilityState === "visible" && navigator.onLine) resume(); }, 60_000);
    window.addEventListener("online", resume);
    window.addEventListener("pagehide", resume);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      clearInterval(interval); window.removeEventListener("online", resume); window.removeEventListener("pagehide", resume);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [config.enabled, localConflict, retryNow]);

  return <Ctx.Provider value={{ ...status, config, updateConfig, autoConfigureFromLocal, checkHealth,
    pullNow: retryNow, pushNow: retryNow, retryNow, resolveConflict, restoreLocal, downloadRecoveryCopies }}>{children}</Ctx.Provider>;
}
