import { CreateMLCEngine } from "@mlc-ai/web-llm";
import { outputJSON, schemaFor, sections } from "./browserQwenFormat";
import type { ReadingMode } from "./aiReading";
import type { BrowserQwenMessage } from "./browserQwen";

const model = "Qwen3-0.6B-q4f16_1-MLC";
const artifact = "https://huggingface.co/mlc-ai/Qwen3-0.6B-q4f16_1-MLC/resolve/8c14ce481d4c692769976ad52afea453a102df19/";
const wasm = "https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/146ed9cd4b4062e967b017fd2291f7106b50599f/web-llm-models/v0_2_87/base/Qwen3-0.6B-q4f16_1_cs1k-webgpu.wasm";
const send = (message: BrowserQwenMessage) => self.postMessage(message);


const rowInstructions: Partial<Record<ReadingMode, string>> = {
  timetable: "内部の回答形式は rows 配列です。授業1コマにつき1行。day は資料に書かれた曜日、period はその時限、value は授業名です。次の曜日の明記まで同じ曜日が続きます。授業が書かれたコマのみ返してください。",
  patch: "内部の回答は日本語のchanges配列です。変更1件につきdate、period、kindを転記してください。全クラスが休講ならkindを全クラス休講にします。明記された変更のみを列挙します。",
  period_times: "内部の回答形式は rows 配列です。1時限につき start と end をHH:MMで記録し、period は時限番号です。全曜日共通・曜日指定なしはdayをsharedにします。指定時限だけを返してください。",
};

self.onmessage = async ({ data }: MessageEvent<{ mode: ReadingMode; prompt: string; text: string }>) => {
  let ready = false;
  try {
    const engine = await CreateMLCEngine(model, {
      logLevel: "SILENT",
      appConfig: {
        cacheBackend: "cache",
        model_list: [{
          model_id: model, model: artifact, model_lib: wasm, required_features: ["shader-f16"],
          overrides: { context_window_size: 4096 },
          integrity: { model_lib: "sha256-snd5f/8SQLqrpngre6Zxg0+GECK5KDyT/LS7fAbQNz0=", onFailure: "error" },
        }],
      },
      initProgressCallback: ({ progress }) => send({ type: "progress", message: `Qwenを準備中… ${Math.round(progress * 100)}%` }),
    });
    ready = true;
    send({ type: "progress", message: "この端末で文章を読み取っています…" });
    const combined: unknown[] = [];
    for (const section of sections(data.mode, data.text)) {
      const completion = await engine.chat.completions.create({
        messages: [
          { role: "system", content: data.prompt + "\n" + (rowInstructions[data.mode] ?? "") + "\n資料に明記された値だけを転記してください。" },
          { role: "user", content: section.text },
        ], max_tokens: 1700, temperature: 0, response_format: { type: "json_object", schema: JSON.stringify(schemaFor(data.mode, section)) },
        extra_body: { enable_thinking: false },
      });
      const first = completion.choices[0];
      // WebLLM primes Qwen3 with this empty block when thinking is disabled.
      const json = first?.message.content?.replace(/^<think>\s*<\/think>\s*/, "").trim();
      if (first?.finish_reason !== "stop" || !json) throw new Error("incomplete");
      if (data.mode === "schedule" || data.mode === "patch") { send({ type: "result", json: outputJSON(data.mode, json) }); return; }
      const { rows } = JSON.parse(json);
      if (!Array.isArray(rows) || !rows.length) throw new Error("empty");
      combined.push(...rows);
    }
    send({ type: "result", json: outputJSON(data.mode, JSON.stringify({ rows: combined })) });
  } catch {
    send({ type: "error", message: ready
      ? "読み取りを完了できませんでした。曜日や行事を少しずつに分けてお試しください。"
      : "モデルを準備できませんでした。モデル配布先への通信、空き容量、ブラウザのWebGPU対応を確認してください。" });
  }
};
