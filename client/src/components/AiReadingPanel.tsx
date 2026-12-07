import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/contexts/LanguageContext";
import {
  browserQwenAvailable,
  readWithBrowserQwen,
  BROWSER_QWEN_DESCRIPTION,
} from "@/lib/browserQwen";
import type { ReadingMode } from "@/lib/aiReading";

type Provider = "apple" | "qwen" | "browserQwen" | "openai";
type Status = {
  available: boolean;
  reason?: string;
  model?: string;
  vision?: boolean;
};
type Providers = Partial<Record<Provider, Status>>;
type Bridge = {
  postMessage: (request: Record<string, unknown>) => Promise<any>;
};
const bridges = () =>
  (
    window as Window & {
      webkit?: {
        messageHandlers?: {
          timetableAppleAI?: Bridge;
          timetableQwenAI?: Bridge;
        };
      };
    }
  ).webkit?.messageHandlers;
const localUrl = "/api/local-ai";
const openAIUrl = "/api/ai/openai";

async function api(url: string, signal: AbortSignal, body?: object) {
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new Error("この配布先では接続できません。");
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "読み取りに失敗しました。");
  return result;
}
const asDataUrl = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("画像を開けません。"));
    reader.readAsDataURL(file);
  });
async function preparePhoto(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
    throw new Error("PNG・JPEG・WebPの画像を選んでください。");
  if (file.size <= 3_000_000) return asDataUrl(file);
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 2800 / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("画像を開けません。");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL("image/jpeg", 0.85);
    if (data.length > 4_000_000)
      throw new Error("表を数枚に分けて選んでください。");
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

interface AiReadingPanelProps {
  mode: ReadingMode;
  prompt: string;
  onStart: () => void;
  onRead: (json: string) => void;
}
export function AiReadingPanel({
  mode,
  prompt,
  onStart,
  onRead,
}: AiReadingPanelProps) {
  const { language } = useLanguage();
  const ja = language === "ja";
  const [providers, setProviders] = useState<Providers>({});
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [chosen, setChosen] = useState<Provider | "">("");
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState("");
  const { nativeApple, nativeQwen } = useMemo(() => {
    const handlers = bridges();
    return {
      nativeApple: handlers?.timetableAppleAI,
      nativeQwen: handlers?.timetableQwenAI,
    };
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    const timeout = window.setTimeout(() => ctrl.abort(), 20000);
    let mounted = true;
    setReady(false);
    setProviders({});
    const update = (value: Providers) => {
      if (mounted) setProviders(p => ({ ...p, ...value }));
    };
    const local = api(localUrl, ctrl.signal).then(s =>
      update({
        ...(!nativeQwen && { qwen: s.qwen }),
        ...(!nativeApple && { apple: s.apple }),
      })
    );
    const cloud = api(openAIUrl, ctrl.signal).then(openai =>
      update({ openai })
    );
    const gpu = browserQwenAvailable().then(available =>
      update({ browserQwen: { available, vision: false } })
    );
    const qwen = nativeQwen
      ?.postMessage({ action: "status" })
      .then(qwen => update({ qwen }));
    const apple = nativeApple
      ?.postMessage({ action: "status" })
      .then(apple => update({ apple }));
    Promise.allSettled([local, cloud, apple, gpu, qwen]).then(() => {
      if (mounted) setReady(true);
      clearTimeout(timeout);
    });
    return () => {
      mounted = false;
      clearTimeout(timeout);
      ctrl.abort();
      active.current?.abort();
    };
  }, [attempt, nativeApple, nativeQwen]);
  useEffect(() => {
    active.current?.abort();
    setBusy(false);
    setError("");
  }, [mode, prompt]);

  const names = {
    apple: "Apple Foundation Models",
    qwen: providers.qwen?.model || "Qwen (Ollama)",
    browserQwen: ja ? "Qwen（ブラウザ・文章）" : "Qwen (browser text)",
    openai: ja ? "OpenAI（本人用）" : "OpenAI (personal)",
  };
  const supports = (id: Provider) =>
    providers[id]?.available && !(photo && providers[id]?.vision === false);
  const provider =
    chosen && supports(chosen)
      ? chosen
      : supports("apple")
        ? "apple"
        : supports("qwen")
          ? "qwen"
          : supports("browserQwen")
            ? "browserQwen"
            : "";
  const read = async () => {
    if (
      !provider ||
      !supports(provider) ||
      (active.current && !active.current.signal.aborted) ||
      (!text.trim() && !photo)
    )
      return;
    const ctrl = new AbortController();
    active.current = ctrl;
    onStart();
    setBusy(true);
    setProgress("");
    setError("");
    try {
      const image = photo ? await preparePhoto(photo) : undefined;
      if (ctrl.signal.aborted) return;
      const input = {
        prompt,
        ...(text.trim() && { text: text.trim() }),
        ...(image && { image }),
      };
      const native =
        provider === "apple"
          ? nativeApple
          : provider === "qwen"
            ? nativeQwen
            : undefined;
      const result =
        provider === "browserQwen"
          ? {
              json: await readWithBrowserQwen({
                mode,
                prompt,
                text,
                signal: ctrl.signal,
                onProgress: setProgress,
              }),
            }
          : native
            ? await native.postMessage({ action: "read", mode, ...input })
            : await api(
                provider === "openai" ? openAIUrl : localUrl,
                ctrl.signal,
                provider === "openai" ? input : { provider, mode, ...input }
              );
      if (ctrl.signal.aborted) return;
      if (result.error || typeof result.json !== "string")
        throw new Error(result.error || "結果を読み取れません。");
      onRead(result.json);
    } catch (e) {
      if (!ctrl.signal.aborted)
        setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (active.current === ctrl) {
        active.current = null;
        if (!ctrl.signal.aborted) setBusy(false);
      }
    }
  };
  return (
    <section className="space-y-2 rounded-lg border p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2">
          {ja ? "読み取り方法" : "Reader"}
          <select
            value={provider}
            disabled={busy}
            onChange={e => {
              setChosen(e.target.value as Provider);
              setError("");
            }}
            className="max-w-full rounded border bg-background px-2 py-1.5"
          >
            {!provider && (
              <option value="">{ja ? "方法を選択" : "Choose a reader"}</option>
            )}
            {(["apple", "qwen", "browserQwen", "openai"] as Provider[]).map(
              id => (
                <option key={id} value={id} disabled={!supports(id)}>
                  {names[id]}
                  {supports(id) ? "" : ja ? "（利用不可）" : " (unavailable)"}
                </option>
              )
            )}
          </select>
        </label>
        <button
          type="button"
          disabled={busy}
          onClick={() => setAttempt(n => n + 1)}
          className="text-muted-foreground underline"
        >
          {ja ? "再確認" : "Refresh"}
        </button>
      </div>
      {!provider && (
        <p role="status" className="text-muted-foreground">
          {!ready
            ? ja
              ? "利用できる方法を確認中…"
              : "Checking available readers…"
            : ja
              ? providers.openai?.available
                ? "本人用OpenAIを選択して読み取れます。"
                : "対応するMac・iPadアプリではAppleを、このMacのローカル版ではOllamaのQwenを使えます。JSONの取り込みも利用できます。"
              : providers.openai?.available
                ? "Select personal OpenAI to read this material."
                : "Use Apple in the compatible native app, Qwen on the local computer, or import JSON."}
        </p>
      )}
      {providers.openai?.reason === "signin" && (
        <p className="text-muted-foreground">
          {ja
            ? "「端末間で同期」から所有者のGoogleアカウントでログインすると、本人用OpenAIを選べます。"
            : "To use personal OpenAI, sign in with the owner’s Google account under Sync across devices."}
        </p>
      )}
      {(provider || providers.openai?.available) && (
        <>
          <label className="block">
            {ja ? "資料の文章" : "Source text"}
            <textarea
              value={text}
              disabled={busy}
              maxLength={provider === "browserQwen" ? 6000 : 24000}
              onChange={e => setText(e.target.value)}
              rows={2}
              placeholder={
                ja
                  ? "表のセルや予定の文章を貼り付け"
                  : "Paste table cells or source text"
              }
              className="mt-1 block w-full rounded border bg-background p-2"
            />
          </label>
          {provider !== "browserQwen" && (
            <label className="block">
              {ja ? "資料の画像" : "Source image"}
              <input
                ref={photoInput}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={busy}
                onChange={e => {
                  setPhoto(e.target.files?.[0] ?? null);
                  setError("");
                }}
                className="mt-1 block w-full"
              />
            </label>
          )}
          {photo && (
            <button
              type="button"
              disabled={busy}
              className="underline"
              onClick={() => {
                setPhoto(null);
                if (photoInput.current) photoInput.current.value = "";
              }}
            >
              {ja ? "画像の選択を解除" : "Clear image"}
            </button>
          )}
          {provider === "browserQwen" && (
            <p className="text-muted-foreground">
              {ja
                ? BROWSER_QWEN_DESCRIPTION
                : "Qwen3 0.6B reads text on this device. The initial download is about 360 MB and requires about 1.4 GB of GPU memory."}
            </p>
          )}
          {provider === "openai" && (
            <p className="text-muted-foreground">
              {ja
                ? "選んだ資料と、読み取りに必要なクラス名・期間などを個人用APIでOpenAIに送ります。"
                : "The selected material and relevant class or term details will be sent to OpenAI with the personal API."}
            </p>
          )}
          {provider && provider !== "openai" && provider !== "browserQwen" && (
            <p className="text-muted-foreground">
              {ja ? "この端末で読み取ります。" : "Processed on this device."}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={
                busy ||
                !provider ||
                !supports(provider) ||
                (!text.trim() && !photo)
              }
              onClick={read}
            >
              {busy
                ? ja
                  ? "読み取り中…"
                  : "Reading…"
                : provider === "browserQwen"
                  ? ja
                    ? "モデルを読み込んで文章を読む"
                    : "Load model and read text"
                  : provider === "openai"
                    ? ja
                      ? "OpenAIに送って読み取る"
                      : "Send to OpenAI"
                    : ja
                      ? "この端末で読み取る"
                      : "Read on this device"}
            </Button>
            {busy && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  active.current?.abort();
                  setBusy(false);
                }}
              >
                {ja ? "中止" : "Cancel"}
              </Button>
            )}
          </div>
        </>
      )}
      {busy && progress && <p role="status">{progress}</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
