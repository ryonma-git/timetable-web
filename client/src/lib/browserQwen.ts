import type { ReadingMode } from "./aiReading";

// Importing this module never loads WebLLM, a worker, or model weights.
export const BROWSER_QWEN_DESCRIPTION = "Qwen3 0.6B・文章専用。初回はモデルなど約360 MBを取得します。文章はこの端末で処理します。GPUメモリの目安は約1.4 GBです。";

export async function browserQwenAvailable(): Promise<boolean> {
  if (!globalThis.isSecureContext || typeof Worker === "undefined" || !navigator.gpu) return false;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    return !!adapter?.features.has("shader-f16");
  } catch { return false; }
}

export interface BrowserQwenRequest {
  mode: ReadingMode;
  prompt: string;
  text: string;
  signal: AbortSignal;
  onProgress?: (message: string) => void;
}
export type BrowserQwenMessage =
  | { type: "progress"; message: string }
  | { type: "result"; json: string }
  | { type: "error"; message: string };

// Called only from the explicit model-download/read action in the import dialog.
export async function readWithBrowserQwen({ mode, prompt, text, signal, onProgress }: BrowserQwenRequest): Promise<string> {
  signal.throwIfAborted();
  if (!text.trim() || !prompt.trim()) throw new Error("読み取りたい文章を入力してください。");
  if (text.length > 6_000 || prompt.length > 9_000) throw new Error("文章を数日分ずつに分けてお試しください。");
  if (!await browserQwenAvailable()) throw new Error("このブラウザでは必要なWebGPU機能を利用できません。");
  signal.throwIfAborted();
  const worker = new Worker(new URL("./browserQwen.worker.ts", import.meta.url), { type: "module", name: "timetable-qwen" });
  try {
    return await new Promise<string>((resolve, reject) => {
      const cancel = () => reject(signal.reason ?? new DOMException("読み取りを中止しました。", "AbortError"));
      const finish = (fn: () => void) => { signal.removeEventListener("abort", cancel); fn(); };
      signal.addEventListener("abort", cancel, { once: true });
      worker.onerror = event => {
        event.preventDefault();
        finish(() => reject(new Error("読み取り機能を起動できませんでした。ブラウザの通信とWebGPU設定を確認してください。")));
      };
      worker.onmessageerror = () => finish(() => reject(new Error("端末内の読み取りに失敗しました。")));
      worker.onmessage = ({ data }: MessageEvent<BrowserQwenMessage>) => {
        if (data.type === "progress") onProgress?.(data.message);
        else if (data.type === "result") finish(() => resolve(data.json));
        else if (data.type === "error") finish(() => reject(new Error(data.message)));
      };
      worker.postMessage({ mode, prompt, text });
    });
  } finally {
    // This also cancels in-flight downloads and model initialization on an abort.
    worker.terminate();
  }
}
