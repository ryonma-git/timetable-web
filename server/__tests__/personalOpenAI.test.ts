import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, request, type Server } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { sessionCookie } from "../accountSession";
import { handlePersonalOpenAI } from "../personalOpenAI";

const key = "synthetic-openai-test-key";
const subject = "synthetic-owner";
const email = "owner@example.test";
const sample = { prompt: "曜日をJSONに", text: "月曜 1時間目 国語" };
const completed = { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: '{"Mon":"国語"}' }] }] };
let server: Server;
let origin: string;
let cookie: string;
let provider = vi.fn();
async function api(method: string, headers: Record<string, string> = {}, body?: unknown) {
  return new Promise<{ status: number; data: Record<string, unknown>; raw: string }>((resolve, reject) => {
    const req = request(origin + "/api/ai/openai", { method, headers }, res => {
      let raw = "";
      res.setEncoding("utf8").on("data", chunk => { raw += chunk; }).on("end", () => {
        resolve({ status: res.statusCode!, data: JSON.parse(raw), raw });
      });
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
const ownerHeaders = () => ({ cookie, origin, "content-type": "application/json" });

beforeEach(async () => {
  server = createServer(handlePersonalOpenAI);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubEnv("ACCOUNT_PUBLIC_ORIGIN", origin);
  vi.stubEnv("GOOGLE_CLIENT_ID", "synthetic-client");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "synthetic-secret");
  vi.stubEnv("ACCOUNT_SESSION_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("OPENAI_OWNER_GOOGLE_SUB", subject);
  vi.stubEnv("OPENAI_OWNER_EMAIL", email);
  vi.stubEnv("OPENAI_API_KEY", key);
  vi.stubEnv("VERCEL", "");
  cookie = sessionCookie({ subject, email, refreshToken: "synthetic-refresh", googleLinked: false }, origin).split(";")[0];
  provider = vi.fn(async () => Response.json(completed));
  vi.stubGlobal("fetch", provider);
});
afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
});

describe("personal OpenAI import", () => {
  it("checks status without contacting OpenAI or exposing identity and credentials", async () => {
    expect((await api("GET")).data).toEqual({ available: false, reason: "signin" });
    expect((await api("GET", { cookie })).data).toEqual({ available: true });
    vi.stubEnv("OPENAI_API_KEY", "");
    expect((await api("GET", { cookie })).data).toEqual({ available: false, reason: "setup" });
    expect(provider).not.toHaveBeenCalled();
  });
  it("requires the exact authenticated owner and origin, including for text-only requests", async () => {
    const nonOwnerCookie = sessionCookie({ subject: "another-user", email, refreshToken: "synthetic", googleLinked: true }, origin).split(";")[0];
    expect((await api("POST", { ...ownerHeaders(), cookie: nonOwnerCookie }, sample)).status).toBe(403);
    expect((await api("POST", { ...ownerHeaders(), cookie: "" }, sample)).status).toBe(401);
    expect((await api("POST", { ...ownerHeaders(), origin: "https://other.example" }, sample)).status).toBe(403);
    expect((await api("POST", { cookie, "content-type": "application/json" }, sample)).status).toBe(403);
    expect(provider).not.toHaveBeenCalled();
  });
  it("accepts a launched Mac browser only on its own direct loopback socket", async () => {
    const token = randomBytes(32).toString("base64url");
    vi.stubEnv("TIMETABLE_PERSONAL_ORIGIN", origin);
    vi.stubEnv("TIMETABLE_PERSONAL_SESSION_SHA256", createHash("sha256").update(token).digest("hex"));
    const local = { origin, cookie: "tt_personal_owner=" + token, "content-type": "application/json" };
    expect((await api("GET", local)).data).toEqual({ available: true });
    expect((await api("GET", { ...local, "x-forwarded-for": "198.51.100.10" })).data.available).toBe(false);
    expect((await api("POST", { ...local, origin: "http://127.0.0.1:1234" }, sample)).status).toBe(403);
    expect((await api("POST", { ...local, cookie: "tt_personal_owner=invalid" }, sample)).status).toBe(401);
    expect(provider).not.toHaveBeenCalled();
  });
  it("returns only completed JSON and sends a single bounded request to the fixed API", async () => {
    const image = "data:image/png;base64,iVBORw0KGgo=";
    const result = await api("POST", ownerHeaders(), { ...sample, image, model: "ignore-from-client", url: "https://other.example" });
    expect(result.data).toEqual({ json: '{"Mon":"国語"}' });
    expect(provider).toHaveBeenCalledTimes(1);
    const [url, args] = provider.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(args.redirect).toBe("error");
    const payload = JSON.parse(args.body as string);
    expect(payload.store).toBe(false);
    expect(payload.model).not.toBe("ignore-from-client");
    expect(payload.input).toEqual([
      { role: "developer", content: expect.stringContaining(sample.prompt) },
      { role: "user", content: [{ type: "input_text", text: sample.text }, { type: "input_image", image_url: image, detail: "high" }] },
    ]);
    expect(JSON.stringify(payload)).not.toContain("synthetic-refresh");
    expect(result.raw).not.toContain(key);
  });
  it.each([
    { text: "1時間目は08:40から09:25、2時間目は09:35から10:20。" },
    { image: "data:image/png;base64,iVBORw0KGgo=" },
  ])("sends a JSON-mode instruction inside input even when the source does not mention JSON", async source => {
    const result = await api("POST", ownerHeaders(), { prompt: "時限と時刻を抽出してください。", ...source });
    expect(result.status).toBe(200);
    const [, args] = provider.mock.calls[0] as unknown as [string, RequestInit];
    const payload = JSON.parse(args.body as string);
    expect(payload.text.format.type).toBe("json_object");
    expect(payload.input[0]).toMatchObject({ role: "developer", content: expect.stringContaining("JSON") });
  });
  it("rejects URLs, oversized text and invalid images before opening the provider", async () => {
    for (const body of [{ ...sample, text: "文".repeat(48_001) }, { ...sample, image: "https://external.example/img" },
      { ...sample, image: "data:image/png;base64,ZmlsZQ==" }, { prompt: "JSON" }]) {
      expect((await api("POST", ownerHeaders(), body)).status).toBe(400);
    }
    expect(provider).not.toHaveBeenCalled();
  });
  it("keeps truncated, refused, malformed and quota responses out of the import preview", async () => {
    provider.mockResolvedValueOnce(Response.json({ ...completed, status: "incomplete" }))
      .mockResolvedValueOnce(Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "refusal" }] }] }))
      .mockResolvedValueOnce(Response.json({ status: "completed", output: [] }))
      .mockResolvedValueOnce(new Response("synthetic private provider detail", { status: 429 }));
    for (const code of [422, 422, 422, 429]) {
      const result = await api("POST", ownerHeaders(), sample);
      expect(result.status).toBe(code);
      expect(result.raw).not.toContain("synthetic");
      expect(result.data).not.toHaveProperty("json");
    }
    expect(provider).toHaveBeenCalledTimes(4);
  });
});
