import {
  DOCUMENTS_STORE,
  ENCRYPTED_HISTORY_STORE,
  openDB,
  SECTIONS_STORE,
  SETTINGS_STORE,
} from "./idb-schema";

const ENCRYPTION_KEY_ID = "encryption-key";
const AES_GCM = { name: "AES-GCM", length: 256 } as const;
const IV_LENGTH = 12;

type KeyRecord = { key: string; value: JsonWebKey };

function cryptoApi(): Crypto {
  if (!globalThis.crypto?.subtle) throw new Error("Web Crypto API is unavailable");
  return globalThis.crypto;
}

function readSetting(db: IDBDatabase): Promise<KeyRecord | undefined> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(SETTINGS_STORE, "readonly")
      .objectStore(SETTINGS_STORE).get(ENCRYPTION_KEY_ID);
    request.onsuccess = () => resolve(request.result as KeyRecord | undefined);
    request.onerror = () => reject(request.error);
  });
}

function countRecords(db: IDBDatabase): Promise<number> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [DOCUMENTS_STORE, SECTIONS_STORE, ENCRYPTED_HISTORY_STORE], "readonly"
    );
    const counts: number[] = [];
    const requests = [DOCUMENTS_STORE, SECTIONS_STORE, ENCRYPTED_HISTORY_STORE]
      .map((name) => tx.objectStore(name).count());
    requests.forEach((request) => {
      request.onsuccess = () => {
        counts.push(request.result);
        if (counts.length === requests.length) resolve(counts.reduce((a, b) => a + b, 0));
      };
      request.onerror = () => reject(request.error);
    });
  });
}

async function importStoredKey(record: KeyRecord): Promise<CryptoKey> {
  try {
    if (!record?.value || record.value.kty !== "oct") throw new Error("Invalid encryption key");
    return await cryptoApi().subtle.importKey("jwk", record.value, AES_GCM, true, ["encrypt", "decrypt"]);
  } catch {
    throw new Error("Stored encryption key is corrupt");
  }
}

async function readExistingKey(db: IDBDatabase): Promise<CryptoKey | undefined> {
  const record = await readSetting(db);
  return record ? importStoredKey(record) : undefined;
}

async function addKey(db: IDBDatabase, record: KeyRecord): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(SETTINGS_STORE, "readwrite");
    tx.objectStore(SETTINGS_STORE).add(record);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Key creation transaction aborted"));
  });
}

/** Get the key for encryption, creating it only on an empty installation. */
async function getEncryptionKeyForEncrypt(): Promise<CryptoKey> {
  const db = await openDB();
  try {
    const existing = await readExistingKey(db);
    if (existing) return existing;

    if (await countRecords(db) !== 0) {
      throw new Error("Encryption key is missing while encrypted records exist");
    }

    const generated = await cryptoApi().subtle.generateKey(AES_GCM, true, ["encrypt", "decrypt"]);
    const value = await cryptoApi().subtle.exportKey("jwk", generated);
    try {
      // add, rather than put, makes key creation atomic across tabs.
      await addKey(db, { key: ENCRYPTION_KEY_ID, value });
      return generated;
    } catch (error) {
      // Another tab won the add race. Never overwrite it; use its key.
      const winner = await readExistingKey(db);
      if (winner) return winner;
      throw error;
    }
  } finally {
    db.close();
  }
}

/** Encrypt UTF-8 text with the installation's AES-GCM key. */
export async function encrypt(text: string): Promise<{ ciphertext: ArrayBuffer; iv: Uint8Array }> {
  const key = await getEncryptionKeyForEncrypt();
  const iv = cryptoApi().getRandomValues(new Uint8Array(IV_LENGTH));
  const ciphertext = await cryptoApi().subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode(text)
  );
  return { ciphertext, iv };
}

/** Decrypt with the existing installation key. This function never creates one. */
export async function decrypt(ciphertext: ArrayBuffer, iv: Uint8Array): Promise<string> {
  const db = await openDB();
  try {
    const record = await readSetting(db);
    if (!record) {
      if (await countRecords(db) !== 0) throw new Error("Encryption key is missing while encrypted records exist");
      throw new Error("Encryption key is missing");
    }
    const key = await importStoredKey(record);
    const plaintext = await cryptoApi().subtle.decrypt({ name: "AES-GCM", iv: iv as unknown as Uint8Array<ArrayBuffer> }, key, ciphertext);
    return new TextDecoder().decode(plaintext);
  } finally {
    db.close();
  }
}
