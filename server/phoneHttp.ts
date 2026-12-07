import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { neon } from "@neondatabase/serverless";

const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const browserOrigins = new Set(["https://ryonma-git.github.io", "https://ryonma-timetable.vercel.app"]);
const maxLength = 1_500_000;
type Request = IncomingMessage & { body?: unknown };

async function body(req: Request) {
  if (Number(req.headers["content-length"]) > maxLength) throw Error();
  if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > maxLength) throw Error();
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

// One explicitly provisioned writer. Revoked rows retain only token hashes and
// counters to prevent a delayed upload from re-enabling a revoked reader.
function store(url: string) {
  const sql = neon(url);
  return {
    async get(reader: string, known: number) {
      const [row] = await sql`SELECT version, saved_at, CASE WHEN version <> ${known} THEN box END AS box
        FROM timetable.phone_views WHERE reader = ${reader} AND box IS NOT NULL`;
      return row;
    },
    async put(writer: string, reader: string, box: string | null) {
      const [, rows] = await sql.transaction([
        sql`CREATE TABLE IF NOT EXISTS timetable.phone_views (
          reader text PRIMARY KEY, writer text NOT NULL, version bigint NOT NULL DEFAULT 1,
          box text, saved_at timestamptz NOT NULL DEFAULT now())`,
        sql`INSERT INTO timetable.phone_views AS v (reader, writer, box) VALUES (${reader}, ${writer}, ${box})
          ON CONFLICT (reader) DO UPDATE SET box = excluded.box, version = v.version + 1, saved_at = now()
          WHERE v.writer = excluded.writer AND (v.box IS NOT NULL OR excluded.box IS NULL)
          RETURNING version, saved_at`,
      ]);
      return rows[0];
    },
  };
}

export async function phoneHttp(req: Request, res: ServerResponse, makeStore = store) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Vary", "Origin, Authorization");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const reply = (code: number, value?: unknown) => {
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json");
    res.end(value === undefined ? undefined : JSON.stringify(value));
  };
  const origin = req.headers.origin;
  if (origin) {
    if (!browserOrigins.has(origin) && !/^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}$/.test(origin))
      return reply(403);
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, If-None-Match");
    res.setHeader("Access-Control-Expose-Headers", "ETag");
    res.setHeader("Access-Control-Max-Age", "3600");
  }
  if (req.method === "OPTIONS") return reply(204);
  if (!["GET","PUT","DELETE"].includes(req.method ?? "")) return reply(405);
  const token = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
  if (!token) return reply(401);
  const url = process.env.TIMETABLE_DATABASE_URL;
  const writer = process.env.PHONE_WRITER_SHA256;
  if (!url || !writer || !/^[a-f0-9]{64}$/.test(writer)) return reply(503);
  const hash = digest(token);
  try {
    if (req.method === "GET") {
      const known = Number(/^"(\d{1,15})"$/.exec(req.headers["if-none-match"] ?? "")?.[1] ?? 0);
      const row = await makeStore(url).get(hash, known);
      if (!row) return reply(401);
      const version = Number(row.version);
      res.setHeader("ETag", '"' + version + '"');
      if (version === known) return reply(304);
      return reply(200, { version, savedAt: new Date(row.saved_at).toISOString(), box: row.box });
    }
    if (!timingSafeEqual(Buffer.from(hash), Buffer.from(writer))) return reply(401);
    let input;
    try { input = await body(req); } catch { return reply(400); }
    if (typeof input?.reader !== "string" || !/^[a-f0-9]{64}$/.test(input.reader) || input.reader === writer) return reply(400);
    const box = req.method === "DELETE" ? null : input.box;
    if (req.method === "PUT" && (typeof box !== "string" || box.length < 40 || box.length > maxLength - 128 || !/^[\w-]+$/.test(box)))
      return reply(400);
    const row = await makeStore(url).put(writer, input.reader, box);
    if (!row) return reply(409);
    return reply(200, { version: Number(row.version), savedAt: new Date(row.saved_at).toISOString() });
  } catch {
    // Never log request bodies, credentials, or database errors with parameters.
    return reply(503);
  }
}
