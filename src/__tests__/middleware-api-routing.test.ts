// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "../middleware";
import { signClientToken, signSessionToken } from "@/lib/auth";
import { applyPaidRouteGuards } from "@/lib/paid-route-guard";

const GOOD_SECRET = "synthetic-api-routing-test-secret-0123456789abcdef";
const SHARED = "synthetic-shared-header";
beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("JWT_SECRET", GOOD_SECRET);
  vi.stubEnv("RITUAL_CLIENT_SECRET", SHARED);
  vi.stubEnv("RITUAL_EMERGENCY_DISABLE_PAID", undefined);
});
afterEach(() => vi.unstubAllEnvs());
function request(headers: Record<string, string> = {}, path = "/api/transcribe") {
  return new NextRequest(`http://localhost:3000${path}`, {
    method: "POST", headers: { "x-client-secret": SHARED, ...headers },
  });
}
async function bearer() {
  return ["Bearer", await signClientToken("synthetic-qa-user")].join(" ");
}

it("MM-06: passes a valid no-Origin bearer request through middleware AND route guard without a cookie", async () => {
  const req = request({ authorization: await bearer() });
  const response = await middleware(req);
  expect(response?.status).toBe(200);
  expect(response?.headers.get("x-middleware-next")).toBe("1");
  expect(response?.headers.has("location")).toBe(false);
  expect(response?.headers.has("access-control-allow-origin")).toBe(false);
  expect((await applyPaidRouteGuards(req, { routeName: "transcribe" })).kind).toBe("allow");
});

it("uses the same credential contract with an allowed Origin and preserves CORS headers", async () => {
  const authorization = await bearer();
  const noOrigin = await middleware(request({ authorization }));
  const browser = await middleware(request({ authorization, origin: "http://localhost:3000" }));
  expect(noOrigin?.status).toBe(200);
  expect(browser?.status).toBe(200);
  expect(browser?.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
});

it("still rejects absent client tokens when Origin is absent", async () => {
  const response = await middleware(request());
  expect(response?.status).toBe(401);
  expect(await response?.json()).toEqual({ error: "client_token_invalid" });
});

it("still rejects a wrong shared header with a valid client token", async () => {
  const response = await middleware(request({ authorization: await bearer(), "x-client-secret": "wrong" }));
  expect(response?.status).toBe(401);
});

it("still rejects a forbidden Origin even with valid credentials", async () => {
  const response = await middleware(request({ authorization: await bearer(), origin: "https://untrusted.example.invalid" }));
  expect(response?.status).toBe(403);
});

it("still rejects a session JWT presented as a client token", async () => {
  const session = await signSessionToken("qa@example.invalid");
  expect((await middleware(request({ authorization: ["Bearer", session].join(" ") })))?.status).toBe(401);
});

it("does not accidentally require a bearer token for auth bootstrap", async () => {
  expect(await middleware(request({}, "/api/auth/client-token"))).toBeUndefined();
});
