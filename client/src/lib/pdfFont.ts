let cachedFont: Promise<string> | null = null;

/** Download only when exporting a PDF; failed loads remain retryable. */
export function loadPdfJapaneseFont(): Promise<string> {
  if (!cachedFont) {
    cachedFont = (async () => {
      const response = await fetch(`${import.meta.env.BASE_URL}fonts/NotoSansJP-Regular.ttf`);
      if (!response.ok) throw new Error("PDF用日本語フォントを読み込めませんでした。接続を確認して、もう一度お試しください。");
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length < 12 || bytes[0] !== 0 || bytes[1] !== 1 || bytes[2] !== 0 || bytes[3] !== 0) {
        throw new Error("PDF用日本語フォントの形式が正しくありません。ページを再読み込みしてください。");
      }
      const chunks: string[] = [];
      for (let i = 0; i < bytes.length; i += 0x8000) chunks.push(String.fromCharCode(...Array.from(bytes.subarray(i, i + 0x8000))));
      return btoa(chunks.join(""));
    })().catch(error => { cachedFont = null; throw error; });
  }
  return cachedFont;
}

/** jsPDF handles BMP glyphs; never silently produce a PDF with missing characters. */
export function assertPdfTextSupported(text: string | string[], glyphFor: (code: number) => number): void {
  const characters = Array.from(Array.isArray(text) ? text.join("") : text);
  const missing = Array.from(new Set(characters.filter(char => {
    const code = char.codePointAt(0)!;
    return !/\s/.test(char) && (code > 0xffff || !glyphFor(code));
  })));
  if (missing.length) throw new Error(`PDFに表示できない文字があります（${missing.slice(0, 8).join(" ")}）。表記を変更するか、Excel形式で保存してください。`);
}
