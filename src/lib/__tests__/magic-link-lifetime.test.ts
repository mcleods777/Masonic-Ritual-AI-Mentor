// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeJwt } from "jose";
import { signMagicLinkToken, verifyMagicLinkToken } from "../auth";

afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("production magic links", () => {
  it("expires 24 hours after issuance, including at the exact boundary", async () => {
    vi.stubEnv("JWT_SECRET", "synthetic-magic-link-lifetime-test-secret-123456");
    vi.useFakeTimers();
    const start = new Date("2030-01-01T00:00:00Z");
    vi.setSystemTime(start);
    const token = await signMagicLinkToken("test@example.test");
    const claims = decodeJwt(token);
    expect(claims.exp! - claims.iat!).toBe(86400);
    vi.setSystemTime(new Date(start.getTime() + 86_399_000));
    expect(await verifyMagicLinkToken(token)).toEqual({ email: "test@example.test" });
    vi.setSystemTime(new Date(start.getTime() + 86_400_000));
    expect(await verifyMagicLinkToken(token)).toBeNull();
  });
});
