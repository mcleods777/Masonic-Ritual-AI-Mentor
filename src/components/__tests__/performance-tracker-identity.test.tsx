import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import PerformanceTracker from "../PerformanceTracker";

vi.mock("@/lib/performance-history", () => ({
  getAllSessions: vi.fn(async () => []),
  clearPerformanceHistory: vi.fn(),
  getHistoryMigrationStatus: vi.fn(async () => ({ legacyRetained: false })),
  getPerformanceSummary: vi.fn(async () => {
    const sections = ["doc-one", "doc-two"].map((documentId) => ({
      documentId, degree: "EA", sectionName: "Synthetic Section", attempts: 1,
      averageAccuracy: 80, bestAccuracy: 80, lastAccuracy: 80,
      lastPracticed: "2030-01-01T00:00:00Z", persistentTroubleSpots: [],
    }));
    return {
      totalSessions: 2, totalLinesAttempted: 2, averageAccuracy: 80, bestAccuracy: 80,
      currentStreak: 2, longestStreak: 2, recentTrend: "steady", weakestSections: sections,
      strongestSections: sections, persistentTroubleSpots: [], lastSessionDate: null,
    };
  }),
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("renders same-named sections from separate documents without duplicate React keys", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  render(<PerformanceTracker />);
  expect(await screen.findAllByText("Synthetic Section")).toHaveLength(4);
  expect(errors.mock.calls.filter((args) => args.some((arg) => typeof arg === "string" && arg.includes("same key")))).toEqual([]);
});
