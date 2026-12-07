import { describe, expect, it } from "vitest";
import { syncCorsDecision } from "../syncCors";
const input = { path: "/api/sync/snapshot", method: "OPTIONS", requestedMethod: "PUT", requestedHeaders: "content-type,x-sync-token",
  origin: "https://app.example", serverOrigin: "https://server.example", allowedOrigins: "https://app.example" };
describe("token API CORS allowlist", () => {
  it("allows an explicitly listed origin and token header preflight", () => {
    expect(syncCorsDecision(input)).toMatchObject({ status: 204, headers: { "Access-Control-Allow-Origin": "https://app.example" } });
  });
  it("does not expose bootstrap tokens, health, callback, or unrelated routes even to allowed origins", () => {
    for (const path of ["/api/sync/bootstrap-token", "/api/sync/health", "/api/drive/callback", "/other"]) {
      expect(syncCorsDecision({ ...input, path, method: "GET" })).toEqual({ status: 403, headers: {} });
    }
  });
  it("rejects arbitrary origins, wildcard entries, lookalikes, and null origin", () => {
    for (const origin of ["https://other.example", "https://app.example.evil", "null"]) {
      expect(syncCorsDecision({ ...input, origin })).toMatchObject({ status: 403 });
    }
    expect(syncCorsDecision({ ...input, allowedOrigins: "*" })).toMatchObject({ status: 403 });
  });
  it("preserves same-origin and native requests without widening CORS", () => {
    expect(syncCorsDecision({ ...input, method: "PUT", origin: input.serverOrigin })).toEqual({ headers: {} });
    expect(syncCorsDecision({ ...input, method: "PUT", origin: undefined })).toEqual({ headers: {} });
  });
  it("supports only the protected Drive methods and accepted headers", () => {
    expect(syncCorsDecision({ ...input, path: "/api/drive/unlink", requestedMethod: "POST" })).toMatchObject({ status: 204 });
    expect(syncCorsDecision({ ...input, path: "/api/drive/status", requestedMethod: "GET" })).toMatchObject({ status: 204 });
    expect(syncCorsDecision({ ...input, requestedMethod: "DELETE" })).toMatchObject({ status: 403 });
    expect(syncCorsDecision({ ...input, requestedHeaders: "authorization" })).toMatchObject({ status: 403 });
  });
});
