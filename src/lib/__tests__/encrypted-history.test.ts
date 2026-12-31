// @vitest-environment node
import "fake-indexeddb/auto";
import { beforeEach, expect, test, vi } from "vitest";
import { saveSession, getAllSessions, clearPerformanceHistory, getHistoryMigrationStatus } from "../performance-history";
import { openDB, DB_NAME, ENCRYPTED_HISTORY_STORE } from "../idb-schema";
import type { LineScore, PracticeSession } from "../performance-history";
const LEGACY = "masonic-performance";
const session = (id = "s1"): PracticeSession => ({ id, documentId: "doc", documentTitle: "Synthetic private marker", mode: "solo", role: null, degree: "EA", sectionName: "Opening", overallAccuracy: 90, linesAttempted: 1, linesNailed: 1, troubleSpots: ["synthetic-private-word"], startedAt: "2030-01-01T00:00:00.000Z", duration: 1 });
const score = (id = "l1", sessionId = "s1"): LineScore => ({ id, sessionId, sectionName: "Opening", lineIndex: 0, accuracy: 90, wrongWords: 0, missingWords: 0, troubleSpots: [], timestamp: "2030-01-01T00:00:00.000Z" });
function done(tx: IDBTransaction) { return new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); }); }
async function seedLegacy() {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(LEGACY, 1); r.onerror = () => reject(r.error); r.onsuccess = () => resolve(r.result);
    r.onupgradeneeded = () => { r.result.createObjectStore("sessions", { keyPath: "id" }); r.result.createObjectStore("lineScores", { keyPath: "id" }); };
  });
  const tx = db.transaction(["sessions", "lineScores"], "readwrite"); tx.objectStore("sessions").put(session()); tx.objectStore("lineScores").put(score()); await done(tx); db.close();
}
async function records() {
  const db = await openDB();
  try { return await new Promise<Record<string, unknown>[]>((resolve, reject) => { const r = db.transaction(ENCRYPTED_HISTORY_STORE).objectStore(ENCRYPTED_HISTORY_STORE).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }); }
  finally { db.close(); }
}
beforeEach(async () => {
  vi.restoreAllMocks();
  for (const name of [LEGACY, DB_NAME]) await new Promise<void>((resolve, reject) => { const r = indexedDB.deleteDatabase(name); r.onsuccess = () => resolve(); r.onerror = () => reject(r.error); r.onblocked = () => reject(new Error("test connection leaked")); });
});

test("simultaneous migration reads are idempotent and retain the legacy originals", async () => {
  await seedLegacy();
  const results = await Promise.all([getAllSessions(), getAllSessions(), getAllSessions()]);
  for (const result of results) expect(result).toEqual([session()]);
  expect(await records()).toHaveLength(1);
  expect(JSON.stringify(await records())).not.toContain("synthetic-private");
  expect(await getHistoryMigrationStatus()).toEqual({ legacyRetained: true });
  const db = await new Promise<IDBDatabase>((resolve) => { const r = indexedDB.open(LEGACY); r.onsuccess = () => resolve(r.result); });
  const old = await new Promise((resolve) => { const r = db.transaction("sessions").objectStore("sessions").get("s1"); r.onsuccess = () => resolve(r.result); }); db.close();
  expect(old).toEqual(session());
});

test("an interrupted unverified record can resume without deletion or duplicate history", async () => {
  await seedLegacy(); await getAllSessions();
  const db = await openDB(); const tx = db.transaction(ENCRYPTED_HISTORY_STORE, "readwrite");
  const r = tx.objectStore(ENCRYPTED_HISTORY_STORE).get("s1"); r.onsuccess = () => tx.objectStore(ENCRYPTED_HISTORY_STORE).put({ ...r.result, verified: false }); await done(tx); db.close();
  expect(await getAllSessions()).toEqual([session()]);
  expect(await records()).toHaveLength(1);
  expect((await records())[0].verified).toBe(true);
});

test("new saves never create plaintext legacy history and status is accurate", async () => {
  await saveSession(session(), [score()]);
  expect(await getAllSessions()).toEqual([session()]);
  expect(await getHistoryMigrationStatus()).toEqual({ legacyRetained: false });
  expect(JSON.stringify(await records())).not.toContain("synthetic-private");
});

test("clear retains originals but never imports them again", async () => {
  await seedLegacy(); await getAllSessions(); await clearPerformanceHistory();
  expect(await getAllSessions()).toEqual([]);
  expect(await getHistoryMigrationStatus()).toEqual({ legacyRetained: true });
  await saveSession(session("s2"), [score("l2", "s2")]);
  expect((await getAllSessions()).map(s => s.id)).toEqual(["s2"]);
});

test("a damaged encrypted record is retained and fails closed, never replaced by legacy plaintext", async () => {
  await seedLegacy(); await getAllSessions();
  const db = await openDB(); const tx = db.transaction(ENCRYPTED_HISTORY_STORE, "readwrite"); const r = tx.objectStore(ENCRYPTED_HISTORY_STORE).get("s1");
  r.onsuccess = () => tx.objectStore(ENCRYPTED_HISTORY_STORE).put({ ...r.result, ciphertext: new Uint8Array([1, 2, 3]).buffer }); await done(tx); db.close();
  await expect(getAllSessions()).rejects.toBeTruthy();
  expect(await records()).toHaveLength(1);
});

test("encryption failure preserves previously saved history", async () => {
  await saveSession(session(), [score()]);
  const crypto = await import("../storage-crypto");
  vi.spyOn(crypto, "encrypt").mockRejectedValueOnce(new Error("synthetic key unavailable"));
  await expect(saveSession(session("s2"), [score("l2", "s2")])).rejects.toThrow("synthetic key unavailable");
  expect(await getAllSessions()).toEqual([session()]);
});
