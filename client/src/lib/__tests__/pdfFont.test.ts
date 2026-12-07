import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { jsPDF } from "jspdf";
import { assertPdfTextSupported } from "../pdfFont";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe("full Japanese PDF font", () => {
  it("contains previously missing title, school, subject and reason characters", () => {
    const font = readFileSync(new URL("../../../public/fonts/NotoSansJP-Regular.ttf", import.meta.url));
    const doc = new jsPDF();
    doc.addFileToVFS("NotoSansJP.ttf", font.toString("base64"));
    doc.addFont("NotoSansJP.ttf", "NotoSansJP", "normal");
    doc.setFont("NotoSansJP");
    const metadata = doc.getFont().metadata as unknown as { characterToGlyph: (code: number) => number };
    expect(() => assertPdfTextSupported("修正検証用（架空データ）\n総合的な学習の時間\n学校創立記念日・振替授業", code => metadata.characterToGlyph(code))).not.toThrow();
    expect(() => assertPdfTextSupported("😀", code => metadata.characterToGlyph(code))).toThrow("PDFに表示できない文字");
  });
  it("rejects absent glyphs instead of silently omitting them", () => {
    expect(() => assertPdfTextSupported("架空校", code => code === "空".codePointAt(0) ? 0 : 1)).toThrow("空");
    expect(() => assertPdfTextSupported(" \n\t", () => 0)).not.toThrow();
  });
  it("lazy loads once and retries after a failed request", async () => {
    const fontBytes = new Uint8Array([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const fetcher = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true, arrayBuffer: async () => fontBytes.buffer });
    vi.stubGlobal("fetch", fetcher);
    const { loadPdfJapaneseFont } = await import("../pdfFont");
    await expect(loadPdfJapaneseFont()).rejects.toThrow("フォントを読み込めません");
    expect(await loadPdfJapaneseFont()).toBe(btoa(String.fromCharCode(...Array.from(fontBytes))));
    await loadPdfJapaneseFont();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][0]).toMatch(/fonts\/NotoSansJP-Regular\.ttf$/);
  });
  it("rejects an HTML fallback instead of caching it as a font", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new TextEncoder().encode("<!doctype html>").buffer }));
    const { loadPdfJapaneseFont } = await import("../pdfFont");
    await expect(loadPdfJapaneseFont()).rejects.toThrow("形式が正しくありません");
  });
});
