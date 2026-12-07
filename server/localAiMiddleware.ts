import type { IncomingMessage, ServerResponse } from "node:http";
import { getLocalAiStatus, LocalAiError, parseLocalAiRequest, readWithLocalAi } from "./localAi";

export function isLocalAiRequest(req: IncomingMessage): boolean {
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")) return false;
  if (Object.keys(req.headers).some(key => /^(forwarded|x-forwarded-|x-real-ip|via)/i.test(key))) return false;
  const host = req.headers.host;
  if (!host || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(host)) return false;
  const origin = req.headers.origin;
  if (origin) {
    const protocol = ("encrypted" in req.socket && req.socket.encrypted) ? "https:" : "http:";
    try { if (origin !== new URL(protocol + "//" + host).origin) return false; }
    catch { return false; }
  }
  return req.headers["sec-fetch-site"] !== "cross-site";
}

let reading = false;
export async function localAiMiddleware(req: IncomingMessage, res: ServerResponse) {
  const send = (status: number, payload: unknown) => {
    if (res.destroyed) return;
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(payload));
  };
  if (!isLocalAiRequest(req)) { send(403, { error: "端末内の読み取りはこの端末のlocalhostから利用できます。" }); return; }
  if (req.url?.split("?")[0] !== "/") { send(404, { error: "読み取り先が見つかりません。" }); return; }
  const stop = new AbortController();
  res.once("close", () => stop.abort());
  let acquired = false;
  try {
    if (req.method === "GET") { send(200, await getLocalAiStatus(stop.signal)); return; }
    if (req.method !== "POST") { send(405, { error: "指定の方法は利用できません。" }); return; }
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
      send(415, { error: "JSON形式で送信してください。" }); return;
    }
    if (reading) { send(429, { error: "別の読み取りが終了してから実行してください。" }); return; }
    const limit = 5 * 1024 * 1024;
    if (Number(req.headers["content-length"]) > limit) throw new LocalAiError(413, "画像または文章のサイズを小さくしてください。");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new LocalAiError(413, "画像または文章のサイズを小さくしてください。");
      chunks.push(chunk);
    }
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { throw new LocalAiError(400, "JSON形式で送信してください。"); }
    const input = parseLocalAiRequest(body);
    if (reading) throw new LocalAiError(429, "別の読み取りが終了してから実行してください。");
    acquired = reading = true;
    send(200, await readWithLocalAi(input, stop.signal));
  } catch (error) {
    if (error instanceof LocalAiError) send(error.status, { error: error.message });
    else send(503, { error: "端末内のエンジンに接続できません。エンジンの起動を確認してください。" });
  } finally {
    if (acquired) reading = false;
  }
}
