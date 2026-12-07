import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { isInstalledQwen, parseLocalAiRequest } from "../localAi";
import { isLocalAiRequest } from "../localAiMiddleware";

const request = (host: string, origin?: string, ip = "127.0.0.1", extra = {}) => ({
  headers: { host, origin, ...extra }, socket: { remoteAddress: ip },
} as unknown as IncomingMessage);

describe("local document reading", () => {
  it("accepts direct same-origin connections including IPv6 loopback", () => {
    expect(isLocalAiRequest(request("localhost:5173", "http://localhost:5173"))).toBe(true);
    expect(isLocalAiRequest(request("[::1]:3000", undefined, "::1"))).toBe(true);
  });
  it("reserves the local engine for the local app", () => {
    expect(isLocalAiRequest(request("127.0.0.1", "https://another-site.example"))).toBe(false);
    expect(isLocalAiRequest(request("school.example"))).toBe(false);
    expect(isLocalAiRequest(request("localhost", undefined, "192.168.1.2"))).toBe(false);
    expect(isLocalAiRequest(request("localhost", undefined, "127.0.0.1", { "x-forwarded-for": "127.0.0.1" }))).toBe(false);
  });
  it("requires local weight metadata for Qwen", () => {
    const info = { capabilities: ["completion"], model_info: { "general.parameter_count": 1e9, "general.architecture": "qwen35" }, details: { format: "gguf" } };
    expect(isInstalledQwen(info)).toBe(true);
    expect(isInstalledQwen({ ...info, remote_host: "https://ollama.com" })).toBe(false);
    expect(isInstalledQwen({ ...info, model_info: {} })).toBe(false);
    expect(isInstalledQwen({ ...info, remote_model: "qwen" })).toBe(false);
  });
  it("accepts supported local inputs and rejects external image URLs", () => {
    const body = { provider: "apple", prompt: "時程を読み取る", mode: "period_times" };
    expect(parseLocalAiRequest({ ...body, text: "2時間目" }).mode).toBe("period_times");
    expect(() => parseLocalAiRequest({ ...body, image: "https://example.com/file.jpg" })).toThrow();
    expect(() => parseLocalAiRequest({ ...body, text: " " })).toThrow();
    expect(() => parseLocalAiRequest({ ...body, text: "x".repeat(24_001) })).toThrow();
  });
});
