import { ENCRYPTED_HISTORY_STORE, SETTINGS_STORE, openDB } from "./idb-schema";
import { decrypt, encrypt } from "./storage-crypto";
import type { LineScore, PracticeSession } from "./performance-history";

const LEGACY_DB = "masonic-performance";
const TOMBSTONE_KEY = "performanceHistoryCleared";
type Bundle = { session: PracticeSession; lineScores: LineScore[] };
type EncryptedRecord = { id: string; iv: ArrayBuffer; ciphertext: ArrayBuffer; schemaVersion: 1; verified: boolean };

// Serializes this tab's migration/save/clear operations. Database transactions
// additionally guard cross-tab insertions and the legacy-clear tombstone.
let operationQueue: Promise<unknown> = Promise.resolve();
function serial<T>(operation: () => Promise<T>): Promise<T> {
  const result = operationQueue.then(operation, operation);
  operationQueue = result.catch(() => {});
  return result;
}
function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}
function complete(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("History transaction aborted"));
  });
}

async function readLegacy(): Promise<Bundle[]> {
  if (typeof indexedDB.databases === "function") {
    const databases = await indexedDB.databases();
    if (!databases.some((entry) => entry.name === LEGACY_DB)) return [];
  }
  const db = await new Promise<IDBDatabase | null>((resolve, reject) => {
    const r = indexedDB.open(LEGACY_DB);
    let absent = false;
    r.onupgradeneeded = () => { absent = true; r.transaction?.abort(); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => absent ? resolve(null) : reject(r.error);
  });
  if (!db) return [];
  try {
    if (!db.objectStoreNames.contains("sessions") && !db.objectStoreNames.contains("lineScores")) return [];
    if (!db.objectStoreNames.contains("sessions") || !db.objectStoreNames.contains("lineScores")) throw new Error("Legacy history schema is incomplete");
    const tx = db.transaction(["sessions", "lineScores"], "readonly");
    // Queue both reads before awaiting: WebKit may close an idle transaction.
    const [sessions, lines] = await Promise.all([
      request(tx.objectStore("sessions").getAll()) as Promise<PracticeSession[]>,
      request(tx.objectStore("lineScores").getAll()) as Promise<LineScore[]>,
    ]);
    const ids = new Set(sessions.map((s) => s.id));
    if (lines.some((l) => !ids.has(l.sessionId))) throw new Error("Legacy history contains orphaned scores; originals retained");
    const bundles = sessions.map((session) => ({ session, lineScores: lines.filter((line) => line.sessionId === session.id) }));
    bundles.forEach(validateBundle);
    return bundles;
  } finally { db.close(); }
}
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function strings(value: unknown): value is string[] { return Array.isArray(value) && value.every((v) => typeof v === "string"); }
function finite(value: unknown) { return typeof value === "number" && Number.isFinite(value); }
function date(value: unknown) { return typeof value === "string" && Number.isFinite(Date.parse(value)); }
function validateBundle(value: unknown): asserts value is Bundle {
  const invalid = () => { throw new Error("Invalid performance history payload; originals retained"); };
  if (!object(value) || !object(value.session) || !Array.isArray(value.lineScores)) return invalid();
  const s = value.session;
  if (![s.id, s.documentId, s.documentTitle, s.degree].every(v => typeof v === "string") || !s.id ||
      !["solo", "rehearsal"].includes(s.mode as string) || !(s.role === null || typeof s.role === "string") ||
      !(s.sectionName === null || typeof s.sectionName === "string") || !strings(s.troubleSpots) || !date(s.startedAt) ||
      ![s.overallAccuracy, s.linesAttempted, s.linesNailed, s.duration].every(finite)) return invalid();
  const ids = new Set<string>();
  for (const line of value.lineScores) {
    if (!object(line) || typeof line.id !== "string" || !line.id || ids.has(line.id) || line.sessionId !== s.id ||
        typeof line.sectionName !== "string" || !strings(line.troubleSpots) || !date(line.timestamp) ||
        ![line.lineIndex, line.accuracy, line.wrongWords, line.missingWords].every(finite)) return invalid();
    ids.add(line.id);
  }
}
async function decode(record: EncryptedRecord): Promise<Bundle> {
  if (record.schemaVersion !== 1 || typeof record.id !== "string" || Object.prototype.toString.call(record.iv) !== "[object ArrayBuffer]" || Object.prototype.toString.call(record.ciphertext) !== "[object ArrayBuffer]") throw new Error("Invalid encrypted history record");
  const value: unknown = JSON.parse(await decrypt(record.ciphertext, new Uint8Array(record.iv)));
  validateBundle(value);
  if (value.session.id !== record.id) throw new Error("Encrypted history identity mismatch");
  return value;
}
function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  const x = new Uint8Array(a), y = new Uint8Array(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}
async function getRecord(id: string): Promise<EncryptedRecord | undefined> {
  const db = await openDB();
  try { return await request(db.transaction(ENCRYPTED_HISTORY_STORE).objectStore(ENCRYPTED_HISTORY_STORE).get(id)); }
  finally { db.close(); }
}
async function tombstoned(): Promise<boolean> {
  const db = await openDB();
  try { return (await request(db.transaction(SETTINGS_STORE).objectStore(SETTINGS_STORE).get(TOMBSTONE_KEY)))?.value === true; }
  finally { db.close(); }
}
async function seal(bundle: Bundle): Promise<EncryptedRecord> {
  validateBundle(bundle);
  const text = JSON.stringify(bundle);
  const sealed = await encrypt(text);
  const record: EncryptedRecord = { id: bundle.session.id, iv: sealed.iv.slice().buffer, ciphertext: sealed.ciphertext, schemaVersion: 1, verified: false };
  // Validate crypto roundtrip before any persistent replacement.
  if (JSON.stringify(await decode(record)) !== text) throw new Error("Encrypted history verification mismatch");
  return record;
}
async function write(record: EncryptedRecord, migration: boolean): Promise<void> {
  const db = await openDB();
  try {
    const tx = db.transaction([ENCRYPTED_HISTORY_STORE, SETTINGS_STORE], "readwrite");
    const committed = complete(tx);
    const store = tx.objectStore(ENCRYPTED_HISTORY_STORE);
    if (!migration) store.put(record);
    else {
      const tombstone = tx.objectStore(SETTINGS_STORE).get(TOMBSTONE_KEY);
      tombstone.onsuccess = () => {
        if (tombstone.result?.value === true) return;
        const current = store.get(record.id);
        current.onsuccess = () => { if (!current.result) store.add(record); };
      };
    }
    await committed;
  } finally { db.close(); }
}
async function verifyStored(record: EncryptedRecord): Promise<Bundle> {
  // Always decrypt, even when previously verified. A marker is not proof that
  // a key remains usable or that a record has not been damaged since last read.
  const bundle = await decode(record);
  if (!record.verified) {
    const db = await openDB();
    try {
      const tx = db.transaction(ENCRYPTED_HISTORY_STORE, "readwrite");
      const committed = complete(tx);
      const store = tx.objectStore(ENCRYPTED_HISTORY_STORE), r = store.get(record.id);
      r.onsuccess = () => {
        const current = r.result as EncryptedRecord | undefined;
        // Never overwrite another tab's newer write or resurrect a cleared row.
        if (current && sameBytes(current.ciphertext, record.ciphertext) && sameBytes(current.iv, record.iv)) store.put({ ...current, verified: true });
      };
      await committed;
    } finally { db.close(); }
  }
  return bundle;
}
async function migrate(): Promise<void> {
  if (await tombstoned()) return;
  for (const bundle of await readLegacy()) {
    let stored = await getRecord(bundle.session.id);
    if (!stored) {
      await write(await seal(bundle), true);
      stored = await getRecord(bundle.session.id);
    }
    // A concurrent clear may intentionally remove the row. No restoration.
    if (stored) await verifyStored(stored);
  }
}
export function migratePerformanceHistory(): Promise<void> { return serial(migrate); }
export function saveEncryptedSession(session: PracticeSession, lineScores: LineScore[]): Promise<void> {
  return serial(async () => {
    validateBundle({ session, lineScores });
    await migrate();
    const record = await seal({ session, lineScores });
    await write(record, false);
    const stored = await getRecord(record.id);
    if (!stored) throw new Error("History was cleared before verification");
    await verifyStored(stored);
  });
}
export function getEncryptedBundles(): Promise<Bundle[]> {
  return serial(async () => {
    await migrate();
    const db = await openDB();
    let records: EncryptedRecord[];
    try { records = await request(db.transaction(ENCRYPTED_HISTORY_STORE).objectStore(ENCRYPTED_HISTORY_STORE).getAll()); }
    finally { db.close(); }
    return Promise.all(records.map(verifyStored));
  });
}
export function clearEncryptedHistory(): Promise<void> {
  return serial(async () => {
    const db = await openDB();
    try {
      const tx = db.transaction([ENCRYPTED_HISTORY_STORE, SETTINGS_STORE], "readwrite");
      const committed = complete(tx);
      tx.objectStore(ENCRYPTED_HISTORY_STORE).clear();
      tx.objectStore(SETTINGS_STORE).put({ key: TOMBSTONE_KEY, value: true });
      await committed;
    } finally { db.close(); }
  });
}
export async function getHistoryMigrationStatus(): Promise<{ legacyRetained: boolean }> {
  return { legacyRetained: (await readLegacy()).length > 0 };
}
