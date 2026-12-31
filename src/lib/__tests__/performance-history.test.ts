import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  clearPerformanceHistory,
  getAllSessions,
  getLineScoresForSession,
  getSectionStats,
  saveSession,
  type LineScore,
  type PracticeSession,
} from "@/lib/performance-history";

const DB_NAME = "masonic-performance";

function session(overrides: Partial<PracticeSession> = {}): PracticeSession {
  return {
    id: "session-1",
    documentId: "doc-1",
    documentTitle: "Synthetic Ritual",
    mode: "solo",
    role: null,
    degree: "EA",
    sectionName: "Opening",
    overallAccuracy: 80,
    linesAttempted: 1,
    linesNailed: 0,
    troubleSpots: [],
    startedAt: "2026-01-01T00:00:00.000Z",
    duration: 10,
    ...overrides,
  };
}

function score(overrides: Partial<LineScore> = {}): LineScore {
  return {
    id: "score-1",
    sessionId: "session-1",
    sectionName: "Opening",
    lineIndex: 0,
    accuracy: 80,
    wrongWords: 1,
    missingWords: 0,
    troubleSpots: [],
    timestamp: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

beforeEach(async () => {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
});

afterEach(async () => {
  await clearPerformanceHistory();
});

test("rolls back the session and every line score when one line score fails", async () => {
  const first = score({ id: "duplicate-score" });
  const duplicate = score({ id: "bad-score", lineIndex: 1, troubleSpots: [Symbol()] as unknown as string[] });

  await expect(saveSession(session(), [first, duplicate])).rejects.toBeTruthy();
  expect(await getAllSessions()).toEqual([]);
  expect(await getLineScoresForSession("session-1")).toEqual([]);
});

test("isolates same-named sections by document and degree", async () => {
  await saveSession(
    session({ id: "ea-doc-1", documentId: "doc-1", degree: "EA" }),
    [score({ id: "ea-doc-1-score", sessionId: "ea-doc-1", troubleSpots: ["shared"] })],
  );
  await saveSession(
    session({ id: "fc-doc-1", documentId: "doc-1", degree: "FC", startedAt: "2026-01-02T00:00:00.000Z" }),
    [score({ id: "fc-doc-1-score", sessionId: "fc-doc-1", troubleSpots: ["shared"] })],
  );
  await saveSession(
    session({ id: "ea-doc-2", documentId: "doc-2", degree: "EA", startedAt: "2026-01-03T00:00:00.000Z" }),
    [score({ id: "ea-doc-2-score", sessionId: "ea-doc-2", troubleSpots: ["other"] })],
  );

  const stats = await getSectionStats();
  expect(stats).toHaveLength(3);
  expect(stats).toEqual(expect.arrayContaining([
    expect.objectContaining({ documentId: "doc-2", degree: "EA", sectionName: "Opening", attempts: 1, persistentTroubleSpots: ["other"] }),
    expect.objectContaining({ documentId: "doc-1", degree: "EA", sectionName: "Opening", attempts: 1, persistentTroubleSpots: ["shared"] }),
    expect.objectContaining({ documentId: "doc-1", degree: "FC", sectionName: "Opening", attempts: 1, persistentTroubleSpots: ["shared"] }),
  ]));
});

test("preserves section names containing separators without merging identities", async () => {
  await saveSession(session(), [score({ sectionName: "Opening\u0000Part 2" })]);
  expect((await getSectionStats())[0]?.sectionName).toBe("Opening\u0000Part 2");
});

test("counts a trouble word only once per attempt", async () => {
  await saveSession(session({ id: "s1" }), [score({ id: "l1", sessionId: "s1", troubleSpots: ["rare", "rare", "rare"] })]);
  await saveSession(session({ id: "s2" }), [score({ id: "l2", sessionId: "s2" })]);
  await saveSession(session({ id: "s3" }), [score({ id: "l3", sessionId: "s3" })]);
  expect((await getSectionStats())[0]?.persistentTroubleSpots).toEqual([]);
});

test("requires at least half of three attempts, rounding the threshold up", async () => {
  await saveSession(session({ id: "s1" }), [score({ id: "l1", sessionId: "s1", troubleSpots: ["rare", "word"] })]);
  await saveSession(session({ id: "s2", startedAt: "2026-01-02T00:00:00.000Z" }), [score({ id: "l2", sessionId: "s2", troubleSpots: ["word"] })]);
  await saveSession(session({ id: "s3", startedAt: "2026-01-03T00:00:00.000Z" }), [score({ id: "l3", sessionId: "s3" })]);

  expect((await getSectionStats())[0]?.persistentTroubleSpots).toEqual(["word"]);
});
