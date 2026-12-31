import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
const mocks = vi.hoisted(() => ({ summary: vi.fn(), status: vi.fn() }));
vi.mock("@/lib/performance-history", () => ({
  getPerformanceSummary: mocks.summary,
  getHistoryMigrationStatus: mocks.status,
  getAllSessions: vi.fn(async () => []),
  clearPerformanceHistory: vi.fn(),
}));
import PerformanceTracker from "../PerformanceTracker";
beforeEach(() => {
  mocks.summary.mockResolvedValue({ totalSessions: 0 });
  mocks.status.mockResolvedValue({ legacyRetained: true });
});
afterEach(cleanup);
it("discloses retained plaintext history even when the active history is empty", async () => {
  render(<PerformanceTracker />);
  expect(await screen.findByText(/Original unencrypted history is retained/)).toBeTruthy();
});
it("shows migration failures instead of pretending history is empty", async () => {
  mocks.summary.mockRejectedValue(new Error("synthetic verification failure"));
  render(<PerformanceTracker />);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("No Practice History Yet")).toBeNull();
});
