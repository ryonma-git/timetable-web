import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../../../public/sw.js", import.meta.url), "utf8");
function worker(failInstall = false) {
  const listeners: Record<string, (event: any) => void> = {};
  const shell = new Response("<html>same-build-shell</html>");
  const cache = { addAll: vi.fn(async () => { if (failInstall) throw new Error("offline"); }), match: vi.fn(async () => shell), put: vi.fn() };
  const prefix = "timetable-pwa:%2Ftimetable-web%2F:";
  const caches = { open: vi.fn(async () => cache), keys: vi.fn(async () => [`${prefix}previous`, `${prefix}current`, "other-app-v2", "timetable-pwa:%2Fother%2F:previous"]), delete: vi.fn(async () => true) };
  const self = { __TIMETABLE_PRECACHE: { buildId: "current", shell: "app-shell-current.html", onDemand: ["assets/browserQwen.worker-hash.js"], assets: ["app-shell-current.html", "assets/main-hash.js", "assets/export-hash.js", "assets/main-hash.css", "fonts/NotoSansJP-Regular.ttf"] }, registration: { scope: "https://example.test/timetable-web/" }, clients: { claim: vi.fn() }, addEventListener: (name: string, listener: (event: any) => void) => { listeners[name] = listener; }, skipWaiting: vi.fn() };
  const fetch = vi.fn();
  vm.runInNewContext(source, { self, caches, fetch, URL, Request, Set });
  return { listeners, cache, caches, self, fetch, prefix };
}

describe("atomic offline app installation", () => {
  it("waits for the shell, main/dynamic JS, CSS and PDF font before activation", async () => {
    const w = worker(); let pending: Promise<void> | undefined;
    w.listeners.install({ waitUntil: (promise: Promise<void>) => { pending = promise; } });
    await pending;
    const requests = w.cache.addAll.mock.calls[0][0] as unknown as Request[];
    expect(requests.map(r => r.url)).toContain("https://example.test/timetable-web/assets/export-hash.js");
    expect(requests.every(r => r.cache === "reload")).toBe(true);
    expect(requests.some(r => r.url.includes("browserQwen.worker"))).toBe(false);
    expect(w.self.skipWaiting).not.toHaveBeenCalled();
  });
  it("caches the optional GPU worker only upon its first request", async () => {
    const w = worker();
    const url = "https://example.test/timetable-web/assets/browserQwen.worker-hash.js";
    w.cache.match.mockResolvedValueOnce(undefined as unknown as Response);
    w.fetch.mockResolvedValueOnce(new Response("worker code"));
    w.cache.put.mockResolvedValueOnce(undefined);
    let result: Promise<Response> | undefined;
    w.listeners.fetch({ request: new Request(url), respondWith: (r: Promise<Response>) => { result = r; } });
    expect(await (await result!).text()).toBe("worker code");
    expect(w.cache.put).toHaveBeenCalledWith(url, expect.any(Response));
  });
  it("deletes only the failed candidate when a required asset cannot be installed", async () => {
    const w = worker(true); let pending: Promise<void> | undefined;
    w.listeners.install({ waitUntil: (promise: Promise<void>) => { pending = promise; } });
    await expect(pending).rejects.toThrow("offline");
    expect(w.caches.delete.mock.calls).toEqual([[`${w.prefix}current`]]);
    expect(w.self.clients.claim).not.toHaveBeenCalled();
  });
  it("preserves other applications and scopes while retiring its own old version", async () => {
    const w = worker(); let pending: Promise<void> | undefined;
    w.listeners.activate({ waitUntil: (promise: Promise<void>) => { pending = promise; } });
    await pending;
    expect(w.caches.delete.mock.calls).toEqual([[`${w.prefix}previous`]]);
    expect(w.self.clients.claim).toHaveBeenCalledOnce();
  });
  it("serves its matching shell offline and never handles API or foreign-scope requests", async () => {
    const w = worker(); let response: Promise<Response> | undefined;
    w.listeners.fetch({ request: { url: "https://example.test/timetable-web/", method: "GET", mode: "navigate" }, respondWith: (promise: Promise<Response>) => { response = promise; } });
    expect(await (await response!).text()).toBe("<html>same-build-shell</html>");
    expect(w.cache.match).toHaveBeenCalledWith("https://example.test/timetable-web/app-shell-current.html");
    for (const url of ["https://example.test/api/sync/state", "https://example.test/timetable-web/api/drive/status", "https://example.test/other/index.html"]) {
      const respondWith = vi.fn();
      w.listeners.fetch({ request: { url, method: "GET", mode: "navigate" }, respondWith });
      expect(respondWith).not.toHaveBeenCalled();
    }
  });
});
