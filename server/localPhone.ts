import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { pair, publish, revoke } from "../shared/phonePublisher.js";

// Local only. No production API accepts editor documents or returns pairing codes.
export async function localPhone(req: IncomingMessage, res: ServerResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Type", "application/json");
  const reply = (status: number, data = {}) => { res.statusCode = status; res.end(JSON.stringify(data)); };
  const host = req.headers.host ?? "";
  if (req.method !== "POST" || !["::1","127.0.0.1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") ||
      !/^(localhost|127\.0\.0\.1):\d{1,5}$/.test(host) || req.headers.origin !== "http://" + host ||
      req.headers["x-timetable-phone"] !== "1" || process.env.VERCEL ||
      Object.keys(req.headers).some(k => /^(forwarded|x-forwarded-|x-real-ip|via)/i.test(k))) return reply(403);
  let input;
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      if ((size += chunk.length) > 16 * 1024 * 1024) return reply(413);
      chunks.push(Buffer.from(chunk));
    }
    input = JSON.parse(Buffer.concat(chunks).toString());
    if (typeof input?.salt !== "string" || !/^[\w-]{43}$/.test(input.salt)) return reply(400);
  } catch { return reply(400); }
  let writer;
  try {
    const master = (await readFile(join(homedir(), "Library/Application Support/TimetablePhone/writer.key"), "utf8")).trim();
    if (!/^[\w-]{43}$/.test(master)) throw Error();
    writer = master + "." + input.salt;
  } catch { return reply(503, { error: "not_provisioned" }); }
  try {
    if (input.action === "revoke") { await revoke(writer); return reply(200, {revoked:true}); }
    if (input.action === "pair") return reply(200, { code: await pair(writer) });
    if (input.action !== "publish" || typeof input.raw !== "string") return reply(400);
    return reply(200, { savedAt: await publish(input.raw, writer) });
  } catch { return reply(502, {error:"unavailable"}); }
}
