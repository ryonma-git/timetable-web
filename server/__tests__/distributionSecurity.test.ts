import express from "express";
import http from "node:http";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compressedStatic } from "../staticAssets";
import { handleSync, isLocalBootstrapRequest } from "../syncApi";
import { handleRefreshRequest } from "../refreshEngine";

let directory: string;
let server: http.Server;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "timetable-security-"));
  await mkdir(path.join(directory, "public"));
  await writeFile(path.join(directory, "private.json"), '{"syntheticPrivate":true}');
  await writeFile(path.join(directory, "public", "app.js"), 'console.log("synthetic-public")');
  await symlink(path.join(directory, "private.json"), path.join(directory, "public", "link.json"));
  vi.stubEnv("SYNC_DATA_DIR", path.join(directory, "sync"));
  vi.stubEnv("SYNC_TOKEN", "synthetic-test-token");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("SYNC_ALLOW_LOCAL_BOOTSTRAP", "");
  vi.stubEnv("PUBLIC_HOST", "");
  const app = express();
  app.use(compressedStatic(path.join(directory, "public")));
  app.use(express.static(path.join(directory, "public")));
  app.use((_req, res) => res.sendStatus(404));
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
});
afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});
function get(url: string, encoding = "gzip") {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port: (server.address() as import("node:net").AddressInfo).port,
      path: url, headers: { "accept-encoding": encoding } }, res => {
      const chunks: Buffer[] = []; res.on("data", c => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    request.on("error", reject);
  });
}
describe("public distribution server boundaries", () => {
  it("rejects raw/encoded traversal and symlinks outside the public directory, with or without gzip", async () => {
    for (const url of ["/../private.json", "/%2e%2e/private.json", "/%2e%2e%2fprivate.json", "/link.json", "/.hidden.json"]) {
      for (const encoding of ["gzip", "identity"]) expect((await get(url, encoding)).status).toBe(404);
    }
    await expect(readFile(path.join(directory, "private.json.gz"))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("still serves compressed public assets and respects gzip rejection", async () => {
    const compressed = await get("/app.js");
    expect(compressed.status).toBe(200);
    expect(gunzipSync(compressed.body).toString()).toContain("synthetic-public");
    const plain = await get("/app.js", "gzip;q=0, identity");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.body.toString()).toContain("synthetic-public");
  });
  it("does not expose bootstrap in production even with an opt-in and loopback socket", async () => {
    vi.stubEnv("SYNC_ALLOW_LOCAL_BOOTSTRAP", "1");
    expect(isLocalBootstrapRequest("127.0.0.1", { host: "localhost:3000" })).toBe(false);
    expect((await handleSync({ method: "GET", pathname: "/bootstrap-token", token: null, isLocal: true, body: async () => null })).status).toBe(403);
  });
  it("allows opt-in direct development localhost only, not a local proxy or public host", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(isLocalBootstrapRequest("127.0.0.1", { host: "localhost:3000" })).toBe(false);
    vi.stubEnv("SYNC_ALLOW_LOCAL_BOOTSTRAP", "1");
    expect(isLocalBootstrapRequest("127.0.0.1", { host: "localhost:3000" })).toBe(true);
    expect(isLocalBootstrapRequest("127.0.0.1", { host: "localhost:3000", "x-forwarded-for": "203.0.113.42" })).toBe(false);
    expect(isLocalBootstrapRequest("127.0.0.1", { host: "guest.example" })).toBe(false);
    vi.stubEnv("PUBLIC_HOST", "guest.example");
    expect(isLocalBootstrapRequest("127.0.0.1", { host: "localhost:3000" })).toBe(false);
  });
  it("requires authorization and POST before any refresh job can run", async () => {
    expect((await handleRefreshRequest({ action: "run", method: "POST", token: null })).status).toBe(401);
    expect((await handleRefreshRequest({ action: "sources", method: "GET", token: "wrong" })).status).toBe(401);
    expect((await handleRefreshRequest({ action: "run", method: "GET", token: "synthetic-test-token" })).status).toBe(405);
    const health = await handleRefreshRequest({ action: "health", method: "GET", token: "synthetic-test-token" });
    expect(health).toEqual({ status: 200, json: { ok: true } });
  });
});
