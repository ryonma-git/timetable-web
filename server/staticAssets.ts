import type { RequestHandler } from "express";
import path from "node:path";
import { readFile, realpath, stat } from "node:fs/promises";
import { gzip } from "node:zlib";
import { promisify } from "node:util";

const compress = promisify(gzip);
const gzipTarget = /\.(js|css|html|json|svg|map)$/i;
const within = (root: string, file: string) => file.startsWith(`${root}${path.sep}`);

/** Compress only public files; never create cache files beside the requested path. */
export function compressedStatic(publicDirectory: string): RequestHandler {
  return async (req, res, next) => {
    let pathname: string;
    try { pathname = decodeURIComponent(req.path); }
    catch { res.sendStatus(400); return; }
    // Reject raw/encoded traversal, hidden files and platform-dependent separators.
    if (pathname.includes("\\") || pathname.includes("\0") || pathname.split("/").some(part => part.startsWith("."))) {
      res.sendStatus(404); return;
    }
    try {
      const root = await realpath(publicDirectory);
      const candidate = path.resolve(root, `.${pathname}`);
      if (!within(root, candidate)) { res.sendStatus(404); return; }
      const actual = await realpath(candidate);
      if (!within(root, actual)) { res.sendStatus(404); return; }
      const info = await stat(actual);
      if (!info.isFile()) return next();
      if (req.method !== "GET" || !gzipTarget.test(pathname) || !req.acceptsEncodings("gzip")) return next();
      const body = await compress(await readFile(actual));
      res.setHeader("Content-Encoding", "gzip");
      res.vary("Accept-Encoding");
      res.type(path.extname(actual));
      if (/^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\./.test(pathname)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      }
      res.send(body);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return next();
      next(error);
    }
  };
}
