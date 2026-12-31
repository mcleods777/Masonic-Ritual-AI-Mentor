import { openDB, AUDIO_CACHE_STORE } from "./idb-schema";

export interface AudioCacheEntry {
  /** sha256(text|style|voice) — content-addressed cache key */
  key: string;
  /** MIME type of the cached audio blob */
  mimeType: string;
  /** Base64-encoded audio bytes (matches LocalVoice storage pattern) */
  audioBase64: string;
  createdAt: number;
}

/** Read a cached audio entry by key. Returns undefined on miss. */
export async function getCachedAudio(
  key: string
): Promise<AudioCacheEntry | undefined> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(AUDIO_CACHE_STORE, "readonly");
    const request = tx.objectStore(AUDIO_CACHE_STORE).get(key);
    request.onsuccess = () =>
      resolve(request.result as AudioCacheEntry | undefined);
    request.onerror = () => reject(request.error);
  });
}

/** Write a cached audio entry. Silent best-effort — quota errors don't throw. */
export async function putCachedAudio(entry: AudioCacheEntry): Promise<void> {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(AUDIO_CACHE_STORE, "readwrite");
      tx.objectStore(AUDIO_CACHE_STORE).put(entry);
      tx.oncomplete = () => resolve();
      // Quota-exceeded or any DB error: log and continue. Cache is an
      // optimization, not a requirement — the audio already played.
      tx.onerror = () => {
        console.warn("audioCache write failed:", tx.error);
        resolve();
      };
    });
  } catch (err) {
    console.warn("audioCache open failed:", err);
  }
}
