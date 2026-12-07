// Start a private loopback instance and authenticate the browser opened by this Mac user.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

if (process.platform !== "darwin") throw new Error("Macの個人用起動はmacOSで利用できます。");
const port = Number(process.env.TIMETABLE_PERSONAL_PORT || 3419);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("個人用ポート番号を確認してください。");
const origin = `http://127.0.0.1:${port}`;
let ticket = randomBytes(32).toString("base64url");
const cookie = randomBytes(32).toString("base64url");
process.env.TIMETABLE_PERSONAL_ORIGIN = origin;
process.env.TIMETABLE_PERSONAL_SESSION_SHA256 = createHash("sha256").update(cookie).digest("hex");
const configFile = fileURLToPath(new URL("../vite.config.ts", import.meta.url));
const server = await createServer({ configFile, server: { host: "127.0.0.1", port, strictPort: true, open: false },
  plugins: [{
    name: "personal-browser-launch",
    enforce: "pre",
    configureServer(vite) {
      vite.middlewares.use("/api/personal-launch", (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        if (!ticket || req.method !== "GET" || req.url !== `/${ticket}` || `http://${req.headers.host}` !== origin) {
          res.statusCode = 403; res.end(); return;
        }
        ticket = "";
        res.setHeader("Set-Cookie", `tt_personal_owner=${cookie}; HttpOnly; SameSite=Strict; Path=/api/ai/openai`);
        res.writeHead(303, { Location: "/" }); res.end();
      });
    },
  }],
});
try {
  await server.listen();
  const app = spawn("/usr/bin/open", [`${origin}/api/personal-launch/${ticket}`], { stdio: "ignore" });
  app.on("error", () => console.error("ブラウザを開けませんでした。個人用起動をやり直してください。"));
  setTimeout(() => { ticket = ""; }, 90_000).unref();
  console.log(`時間割の個人用画面を開きました。${origin}  終了するには Control+C を押してください。`);
} catch {
  await server.close();
  console.error(`個人用画面を起動できません。すでに起動中の場合は ${origin} を開いてください。`);
  process.exitCode = 1;
}
