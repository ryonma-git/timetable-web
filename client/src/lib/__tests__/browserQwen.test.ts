import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browserQwenAvailable, readWithBrowserQwen } from "../browserQwen";

let current: FakeWorker;
class FakeWorker {
  onmessage?: (e: { data: unknown }) => void;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() { current = this; }
}
const adapter = vi.fn();
beforeEach(() => {
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("navigator", { gpu: { requestAdapter: adapter } });
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("unexpected network request"); }));
  adapter.mockReset().mockResolvedValue({ features: new Set(["shader-f16"]) });
});
afterEach(() => vi.unstubAllGlobals());
describe("on-demand browser Qwen", () => {
  it("checks only the GPU and rejects unsupported adapters without downloading", async () => {
    expect(await browserQwenAvailable()).toBe(true);
    adapter.mockResolvedValue({ features: new Set() });
    expect(await browserQwenAvailable()).toBe(false);
    await expect(readWithBrowserQwen({ mode: "timetable", prompt: "JSON", text: "国語", signal: new AbortController().signal })).rejects.toThrow("WebGPU");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("reports progress, returns the worker result and releases the GPU worker", async () => {
    const onProgress = vi.fn();
    const result = readWithBrowserQwen({ mode: "timetable", prompt: "時間割のJSON", text: "月曜 国語", signal: new AbortController().signal, onProgress });
    await vi.waitFor(() => expect(current?.postMessage).toHaveBeenCalledWith({ mode: "timetable", prompt: "時間割のJSON", text: "月曜 国語" }));
    current.onmessage?.({ data: { type: "progress", message: "準備中" } });
    current.onmessage?.({ data: { type: "result", json: '{"Mon":"国語"}' } });
    expect(await result).toBe('{"Mon":"国語"}');
    expect(onProgress).toHaveBeenCalledWith("準備中");
    expect(current.terminate).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("terminates even while the worker is downloading the model", async () => {
    const ctrl = new AbortController();
    const result = readWithBrowserQwen({ mode: "timetable", prompt: "JSON", text: "一限", signal: ctrl.signal });
    await vi.waitFor(() => expect(current.postMessage).toHaveBeenCalledWith({ mode: "timetable", prompt: "JSON", text: "一限" }));
    ctrl.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(current.terminate).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("small-model table extraction", () => {
  it("anchors explicitly labelled days and periods while keeping tabular column headings together", async () => {
    const { sections, schemaFor } = await import("../browserQwenFormat");
    const grouped = sections("timetable", "月曜 1限 国語、2限 算数。火曜 1限 体育。");
    expect(grouped.map(s => s.days)).toEqual([["Mon"], ["Tue"]]);
    const constraints = JSON.parse(JSON.stringify(schemaFor("timetable", grouped[1])));
    expect(constraints.properties.rows.items.properties.period.enum).toEqual([1]);
    const patch = JSON.parse(JSON.stringify(schemaFor("patch", {text:"11月24日の2限は3年1組のみ休講",days:[]})));
    expect(patch.properties.changes.items.properties.period.enum).toEqual([2]);
    expect(patch.properties.changes.items.properties.kind.enum).not.toContain("全クラス休講");
    expect(sections("timetable", "月曜 火曜\n1限 国語 体育")).toHaveLength(1);
    expect(sections("period_times", "全曜日共通。1限8:40から9:25")[0].days).toEqual(["shared"]);
  });
  it("returns sparse weekday and time grids and detects duplicate cells", async () => {
    const {outputJSON} = await import("../browserQwenFormat");
    const row = { day: "Tue", period: 1, value: "体育" };
    expect(JSON.parse(outputJSON("timetable", JSON.stringify({ rows: [row] })))).toEqual({ weekdays: { Tue: { 1: "体育" } } });
    expect(() => outputJSON("timetable", JSON.stringify({ rows: [row, row] }))).toThrow();
    const times = JSON.stringify({ rows: [{day:"shared", period:1, start:"8:40", end:"9:25"}] });
    expect(JSON.parse(outputJSON("period_times", times))).toEqual({mode:"shared", shared:{1:{start:"08:40",end:"09:25"}}, by_day:{}});
  });
});
