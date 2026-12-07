// Package the verified guest site and account-scoped handlers only.
// The output can be deployed with `vercel deploy --prebuilt --prod`.
import { build } from "esbuild";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
execFileSync("pnpm", ["build:guest"], { stdio: "inherit" });
const guest = path.join(root, "dist/guest");
const manifest = JSON.parse(
  await readFile(path.join(guest, "release-manifest.json"), "utf8")
);
if (manifest.distribution !== "guest")
  throw new Error("Expected the guest release.");
await mkdir(".vercel", { recursive: true });
const out = await mkdtemp(path.join(root, ".vercel/guest-"));
await cp(guest, path.join(out, "static"), { recursive: true });
const status = path.join(out, "static/api");
await mkdir(status, { recursive: true });
await writeFile(
  path.join(status, "local-ai.json"),
  JSON.stringify({ apple: { available: false }, qwen: { available: false } })
);
async function bundle(name, entry) {
  const dir = path.join(out, "functions", name + ".func");
  await mkdir(dir, { recursive: true });
  await build({
    entryPoints: [entry],
    platform: "node",
    format: "esm",
    bundle: true,
    target: "node22",
    outfile: path.join(dir, "index.mjs"),
    minify: false,
  });
  await writeFile(
    path.join(dir, ".vc-config.json"),
    JSON.stringify({
      runtime: "nodejs24.x",
      launcherType: "Nodejs",
      handler: "index.mjs",
      maxDuration: 120,
    })
  );
}
await bundle("api/account", "api/account/[...path].ts");
await bundle("api/phone", "api/phone.ts");
await bundle("api/ai/openai", "api/ai/openai.ts");
await writeFile(
  path.join(out, "config.json"),
  JSON.stringify({
    version: 3,
    routes: [
      { src: "^/api/account/(.*)$", dest: "/api/account" },
      { src: "^/api/local-ai$", methods: ["GET"], dest: "/api/local-ai.json" },
      { handle: "filesystem" },
      { src: "^/api/.*$", status: 404 },
      { src: "^/.*$", dest: "/index.html" },
    ],
  })
);
await writeFile(
  path.join(out, "builds.json"),
  JSON.stringify({ target: "production", builds: [] })
);
await rm(".vercel/output", { recursive: true, force: true });
await rename(out, ".vercel/output");
console.log("Vercel guest build ready (" + manifest.buildId + ")");
