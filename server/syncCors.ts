/** Exact allowlist for token-protected API routes. No wildcard or credential cookies. */
const methods: Record<string, string[]> = {
  "/api/sync/snapshot": ["GET", "PUT"], "/api/sync/versions": ["GET"],
  "/api/drive/status": ["GET"], "/api/drive/auth-url": ["GET"],
  "/api/drive/token": ["GET"], "/api/drive/unlink": ["POST"],
  "/api/refresh/health": ["GET"], "/api/refresh/sources": ["GET"], "/api/refresh/run": ["POST"],
};
export function syncCorsDecision(input: {
  path: string; method: string; origin?: string; serverOrigin: string;
  requestedMethod?: string; requestedHeaders?: string; allowedOrigins?: string;
}): { status?: number; headers: Record<string, string> } {
  const { origin } = input;
  if (!origin || origin === input.serverOrigin) return { headers: {} };
  const allowlist = (input.allowedOrigins ?? process.env.SYNC_ALLOWED_ORIGINS ?? "").split(",").map(s => s.trim()).filter(s => {
    try { const u = new URL(s); return /^https?:$/.test(u.protocol) && u.origin === s; } catch { return false; }
  });
  const allowedMethods = methods[input.path.split("?")[0].replace(/\/+$/, "")];
  if (!allowedMethods || !allowlist.includes(origin)) return { status: 403, headers: {} };
  const method = input.method === "OPTIONS" ? input.requestedMethod ?? "" : input.method;
  const headers = (input.requestedHeaders ?? "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
  if (!allowedMethods.includes(method) || headers.some(h => !["content-type", "x-sync-token"].includes(h))) {
    return { status: 403, headers: {} };
  }
  return { status: input.method === "OPTIONS" ? 204 : undefined, headers: {
    "Access-Control-Allow-Origin": origin, "Vary": "Origin",
    "Access-Control-Allow-Methods": allowedMethods.join(", "),
    "Access-Control-Allow-Headers": "Content-Type, X-Sync-Token", "Access-Control-Max-Age": "300",
  } };
}
interface RequestLike { method?: string; headers: Record<string, string | string[] | undefined> }
interface ResponseLike {
  statusCode: number; setHeader(name: string, value: string): unknown;
  removeHeader(name: string): unknown; end(body?: string): unknown;
}
export function applySyncCors(req: RequestLike, res: ResponseLike, path: string, serverOrigin: string): boolean {
  const header = (name: string) => { const value = req.headers[name]; return Array.isArray(value) ? value[0] : value; };
  // In dev Vite may have added localhost CORS headers before this API middleware.
  for (const name of ["Access-Control-Allow-Origin", "Access-Control-Allow-Credentials", "Access-Control-Allow-Methods", "Access-Control-Allow-Headers"]) res.removeHeader(name);
  const result = syncCorsDecision({ path, serverOrigin, method: req.method ?? "GET", origin: header("origin"),
    requestedMethod: header("access-control-request-method"), requestedHeaders: header("access-control-request-headers") });
  for (const [name, value] of Object.entries(result.headers)) res.setHeader(name, value);
  if (result.status !== undefined) {
    res.statusCode = result.status;
    if (result.status === 204) res.end();
    else { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ error: "origin_not_allowed" })); }
    return true;
  }
  return false;
}
