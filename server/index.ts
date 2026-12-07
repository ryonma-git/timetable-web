import express from "express";
import { localPhone } from "./localPhone";
import { accountHttp } from "./accountHttp";
import { localAiMiddleware } from "./localAiMiddleware";
import { handlePersonalOpenAI } from "./personalOpenAI";
import { createServer } from "http";
import path from "path";
import { fileURLToPath } from "url";
import { handleRefreshRequest, actionFromPath } from "./refreshEngine";
import { handleSync, isLocalBootstrapRequest } from "./syncApi";
import { applySyncCors } from "./syncCors";
import { handleDriveApi, normalizeDrivePath } from "./driveApi";
import { compressedStatic } from "./staticAssets";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const server = createServer(app);
  app.use("/api/local-phone", localPhone);
  app.use("/api/account", accountHttp);
  app.use("/api/local-ai", localAiMiddleware);
  app.use("/api/ai/openai", handlePersonalOpenAI);

  // Authenticate administrative operations before starting any external acquisition.
  app.use(["/api/sync", "/api/drive", "/api/refresh"], (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!applySyncCors(req, res, req.originalUrl, `${req.protocol}://${req.get("host")}`)) next();
  });
  app.all("/api/refresh/:action", async (req, res) => {
    const action = actionFromPath(`/${req.params.action}`);
    if (!action) { res.status(404).json({ ok: false, error: "unknown_action" }); return; }
    const { status, json } = await handleRefreshRequest({ action, method: req.method, token: req.header("x-sync-token") || null });
    res.status(status).json(json);
  });

  // 時間割スナップショット同期API（自宅サーバ本番）。
  app.use("/api/sync", express.json({ limit: "8mb" }), async (req, res) => {
    // どの端末がいつ何を叩いたかを残す（「iPhoneから届いていない」等の切り分け用）
    const ua = req.header("user-agent") || "";
    const kind = /iPhone|iPad|iPod/i.test(ua) ? "iOS" : /Macintosh/i.test(ua) ? "Mac" : "その他";
    console.log(
      `[sync] ${new Date().toISOString()} ${req.method} ${req.path} from=${kind} ip=${req.socket.remoteAddress} ua=${ua.slice(0, 80)}`
    );
    const { status, json } = await handleSync({
      method: req.method,
      pathname: req.path || "/",
      token: (req.header("x-sync-token") as string) || null,
      isLocal: isLocalBootstrapRequest(req.socket.remoteAddress, req.headers),
      body: async () => req.body ?? null,
    });
    if (status === 204) {
      res.status(204).end();
      return;
    }
    res.status(status).json(json);
  });

  // Google Drive サーバー経由ログイン（都度ログイン解消。任意・GOOGLE_CLIENT_SECRET未設定なら404扱い）
  app.get("/api/drive/*", async (req, res) => {
    console.log(`[drive] ${new Date().toISOString()} GET ${req.path} ip=${req.socket.remoteAddress}`);
    const r = await handleDriveApi({
      method: req.method,
      pathname: normalizeDrivePath(req.originalUrl),
      token: (req.header("x-sync-token") as string) || null,
      query: new URLSearchParams(req.query as Record<string, string>),
      origin: `${req.protocol}://${req.get("host")}`,
    });
    if (r.html) {
      res.status(r.status).type("html").send(r.html);
      return;
    }
    res.status(r.status).json(r.json);
  });
  app.post("/api/drive/*", async (req, res) => {
    console.log(`[drive] ${new Date().toISOString()} POST ${req.path} ip=${req.socket.remoteAddress}`);
    const r = await handleDriveApi({
      method: req.method,
      pathname: normalizeDrivePath(req.originalUrl),
      token: (req.header("x-sync-token") as string) || null,
      query: new URLSearchParams(),
      origin: `${req.protocol}://${req.get("host")}`,
    });
    res.status(r.status).json(r.json);
  });

  // Serve static files from dist/public in production
  const staticPath =
    process.env.NODE_ENV === "production"
      ? path.resolve(__dirname, "public")
      : path.resolve(__dirname, "..", "dist", "public");

  app.use(compressedStatic(staticPath));

  app.use(express.static(staticPath));

  // Handle client-side routing - serve index.html for all routes
  app.get("*", (_req, res) => {
    res.sendFile(path.join(staticPath, "index.html"));
  });

  const port = process.env.PORT || 3000;

  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });
}

startServer().catch(console.error);
