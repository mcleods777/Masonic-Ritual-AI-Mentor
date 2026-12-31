import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { DB_NAME, DOCUMENTS_STORE, SETTINGS_STORE, ENCRYPTED_HISTORY_STORE, openDB } from "../idb-schema";
import { decrypt, encrypt } from "../storage-crypto";

Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve();
  });
}

function openRaw(version?: number): Promise<IDBDatabase> {
  if (version === undefined) return openDB();
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, version);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function put(db: IDBDatabase, store: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function setting(): Promise<unknown> {
  const db = await openRaw();
  return new Promise((resolve, reject) => {
    const request = db.transaction(SETTINGS_STORE).objectStore(SETTINGS_STORE).get("encryption-key");
    request.onsuccess = () => { db.close(); resolve(request.result?.value); };
    request.onerror = () => { db.close(); reject(request.error); };
  });
}

beforeEach(deleteDatabase);

describe("shared storage encryption", () => {
  it("round trips text and reuses the existing JWK unchanged", async () => {
    const first = await encrypt("secret");
    const before = await setting();
    expect(await decrypt(first.ciphertext, first.iv)).toBe("secret");
    const second = await encrypt("again");
    expect(await decrypt(second.ciphertext, second.iv)).toBe("again");
    expect(await setting()).toEqual(before);
  });

  it("fails closed for a corrupt existing key without replacing it", async () => {
    const db = await openRaw();
    const corrupt = { key: "encryption-key", value: { kty: "oct", k: "not-valid" } };
    await put(db, SETTINGS_STORE, corrupt);
    db.close();
    await expect(encrypt("secret")).rejects.toThrow();
    const after = await setting();
    expect(after).toEqual(corrupt.value);
  });

  it("fails closed when encrypted records exist but the key is missing", async () => {
    const db = await openRaw();
    await put(db, DOCUMENTS_STORE, { id: "doc", rawTextCipher: new ArrayBuffer(1), rawTextIv: new Uint8Array(12) });
    db.close();
    await expect(decrypt(new ArrayBuffer(1), new Uint8Array(12))).rejects.toThrow();
    const check = await openRaw();
    expect((await new Promise<number>((resolve, reject) => {
      const request = check.transaction(SETTINGS_STORE).objectStore(SETTINGS_STORE).count();
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    }))).toBe(0);
    check.close();
  });

  it("does not create a key while decrypting an empty installation", async () => {
    await expect(decrypt(new ArrayBuffer(1), new Uint8Array(12))).rejects.toThrow();
    expect(await setting()).toBeUndefined();
  });

  it("concurrent encrypt/decrypt calls converge on one key", async () => {
    const encrypted = await Promise.all(Array.from({ length: 12 }, (_, i) => encrypt(`value-${i}`)));
    expect(await Promise.all(encrypted.map((v) => decrypt(v.ciphertext, v.iv)))).toEqual(
      Array.from({ length: 12 }, (_, i) => `value-${i}`)
    );
    const db = await openRaw();
    const count = await new Promise<number>((resolve, reject) => {
      const request = db.transaction(SETTINGS_STORE).objectStore(SETTINGS_STORE).count();
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    db.close();
    expect(count).toBe(1);
  });

  it("recognizes encrypted history as requiring an existing key", async () => {
    const db = await openRaw();
    await put(db, ENCRYPTED_HISTORY_STORE, { id: "h", ciphertext: new ArrayBuffer(1), iv: new Uint8Array(12) });
    db.close();
    await expect(encrypt("secret")).rejects.toThrow();
  });
});
