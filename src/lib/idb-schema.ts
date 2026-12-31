/**
 * Single source of truth for the app's IndexedDB schema.
 * All migrations are additive and guarded, preserving existing stores/records.
 */

export const DB_NAME = "masonic-ritual-mentor";
export const DB_VERSION = 6;

export const DOCUMENTS_STORE = "documents";
export const SECTIONS_STORE = "sections";
export const SETTINGS_STORE = "settings";
export const VOICES_STORE = "voices";
export const AUDIO_CACHE_STORE = "audioCache";
export const FEEDBACK_TRACES_STORE = "feedbackTraces";
export const ENCRYPTED_HISTORY_STORE = "encryptedHistory";

export interface FeedbackTrace {
  id: string;
  documentId: string;
  sectionId: string;
  lineId: string;
  variantId: string;
  promptHash: string;
  completionHash: string;
  timestamp: number;
  ratingSignal?: "helpful" | "unhelpful" | null;
}

export function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(DOCUMENTS_STORE)) db.createObjectStore(DOCUMENTS_STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(SECTIONS_STORE)) {
        const store = db.createObjectStore(SECTIONS_STORE, { keyPath: "id" });
        store.createIndex("documentId", "documentId", { unique: false });
        store.createIndex("degree", "degree", { unique: false });
      }
      if (!db.objectStoreNames.contains(SETTINGS_STORE)) db.createObjectStore(SETTINGS_STORE, { keyPath: "key" });
      if (!db.objectStoreNames.contains(VOICES_STORE)) db.createObjectStore(VOICES_STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(AUDIO_CACHE_STORE)) {
        const store = db.createObjectStore(AUDIO_CACHE_STORE, { keyPath: "key" });
        store.createIndex("createdAt", "createdAt", { unique: false });
      }
      if (!db.objectStoreNames.contains(FEEDBACK_TRACES_STORE)) {
        const store = db.createObjectStore(FEEDBACK_TRACES_STORE, { keyPath: "id" });
        store.createIndex("documentId", "documentId", { unique: false });
        store.createIndex("timestamp", "timestamp", { unique: false });
        store.createIndex("variantId", "variantId", { unique: false });
      }
      if (!db.objectStoreNames.contains(ENCRYPTED_HISTORY_STORE)) {
        db.createObjectStore(ENCRYPTED_HISTORY_STORE, { keyPath: "id" });
      }
    };
  });
}
