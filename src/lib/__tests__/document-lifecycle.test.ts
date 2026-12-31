import { describe, expect, it, vi } from "vitest";
import { getDocumentLifecycle } from "../document-lifecycle";

describe("getDocumentLifecycle", () => {
  it("flags a document with no lifecycle metadata as unknown", () => {
    expect(getDocumentLifecycle({})).toBe("unknown");
  });

  it("accepts an open v1 document", () => {
    expect(getDocumentLifecycle({ lifecycleVersion: 1, expiresAt: null })).toBe("active");
  });

  it("accepts a future expiration and expires a closed document", () => {
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
    expect(getDocumentLifecycle({ lifecycleVersion: 1, expiresAt: "2026-06-01T12:00:01.000Z" })).toBe("active");
    expect(getDocumentLifecycle({ lifecycleVersion: 1, expiresAt: "2026-06-01T11:59:59.000Z" })).toBe("expired");
  });

  it("treats the exact expiration boundary as expired", () => {
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
    expect(getDocumentLifecycle({ lifecycleVersion: 1, expiresAt: "2026-06-01T12:00:00.000Z" })).toBe("expired");
  });

  it("fails closed for malformed known metadata", () => {
    expect(getDocumentLifecycle({ lifecycleVersion: 2, expiresAt: null })).toBe("invalid");
    expect(getDocumentLifecycle({ lifecycleVersion: 1 })).toBe("invalid");
    expect(getDocumentLifecycle({ lifecycleVersion: 1, expiresAt: "not-a-date" })).toBe("invalid");
    expect(getDocumentLifecycle({ expiresAt: "2026-06-01T12:00:00.000Z" })).toBe("invalid");
  });
});
