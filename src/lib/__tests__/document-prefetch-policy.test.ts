import { expect, it } from "vitest";
import * as lifecycle from "../document-lifecycle";
it("excludes time-bound and malformed documents from unbounded background voice prefetch", () => {
  const can = (lifecycle as unknown as { canBackgroundPrefetch?: (doc: object) => boolean }).canBackgroundPrefetch;
  expect(can?.({ lifecycleVersion: 1, expiresAt: "2099-01-01T00:00:00.000Z" })).toBe(false);
  expect(can?.({ lifecycleVersion: 1 })).toBe(false);
  expect(can?.({ expiresAt: "2000-01-01T00:00:00.000Z" })).toBe(false);
  expect(can?.({ lifecycleVersion: 1, expiresAt: null })).toBe(true);
  expect(can?.({})).toBe(true);
});
