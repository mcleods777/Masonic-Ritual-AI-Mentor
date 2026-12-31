// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "../middleware";
import { SESSION_COOKIE_NAME, signSessionToken } from "@/lib/auth";

const GOOD_SECRET = "synthetic-local-test-secret-0123456789abcdef";

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("RITUAL_CLIENT_SECRET", "");
});
afterEach(() => vi.unstubAllEnvs());

function request(path: string, cookie?: string) {
  return new NextRequest(`http://localhost:3000${path}`, {
    headers: cookie ? { cookie: `${SESSION_COOKIE_NAME}=${cookie}` } : {},
  });
}

describe("MM-01: invalid authentication configuration fails closed", () => {
  it.each([undefined, "", "synthetic-short"])(
    "rejects protected production pages when JWT configuration is %s",
    async (secret) => {
      vi.stubEnv("JWT_SECRET", secret);
      const response = await middleware(request("/practice"));
      expect(response?.status).toBe(503);
      expect(response?.headers.get("cache-control")).toBe("no-store");
      expect(await response?.json()).toEqual({ error: "auth_unavailable" });
    },
  );

  it.each(["/api/transcribe", "/api/auth/client-token", "/upload"])(
    "rejects %s with a short production secret instead of bypassing auth",
    async (path) => {
      vi.stubEnv("JWT_SECRET", "synthetic-short");
      const response = await middleware(request(path));
      expect(response?.status).toBe(503);
      expect(response?.headers.get("cache-control")).toBe("no-store");
      expect(await response?.json()).toEqual({ error: "auth_unavailable" });
    },
  );

  it("also rejects a configured-but-invalid secret during development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("JWT_SECRET", "synthetic-short");
    expect((await middleware(request("/practice")))?.status).toBe(503);
  });

  it("preserves secret-free local development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("JWT_SECRET", undefined);
    expect(await middleware(request("/practice"))).toBeUndefined();
  });

  it("preserves the independent cron route boundary when JWT is unavailable", async () => {
    vi.stubEnv("JWT_SECRET", undefined);
    const response = await middleware(request("/api/cron/spend-alert"));
    expect(response?.status).toBe(200);
    expect(response?.headers.get("x-middleware-next")).toBe("1");
    // The route's own CRON_SECRET check remains mandatory and has a separate composed test.
  });

  it("keeps valid production sessions working and redirects unsigned page requests", async () => {
    vi.stubEnv("JWT_SECRET", GOOD_SECRET);
    expect((await middleware(request("/practice")))?.status).toBe(307);
    const session = await signSessionToken("qa@example.invalid");
    expect(await middleware(request("/practice", session))).toBeUndefined();
    expect(await middleware(request("/signin"))).toBeUndefined();
  });
});
