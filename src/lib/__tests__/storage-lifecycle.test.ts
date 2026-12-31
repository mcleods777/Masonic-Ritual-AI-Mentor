import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MRAMDocument } from "../mram-format";

vi.mock("../storage-crypto", () => ({
  encrypt: vi.fn(async (text: string) => ({
    ciphertext: new TextEncoder().encode(text).buffer,
    iv: new Uint8Array(12),
  })),
  decrypt: vi.fn(async (ciphertext: ArrayBuffer) => new TextDecoder().decode(ciphertext)),
}));

import { DB_NAME, openDB, DOCUMENTS_STORE } from "../idb-schema";
import { listDocuments, saveMRAMDocument } from "../storage";

const doc = (expiresAt?: string): MRAMDocument => ({
  format: "MRAM",
  version: 1,
  metadata: {
    jurisdiction: "Test",
    degree: "EA",
    ceremony: "Test",
    checksum: "",
    ...(expiresAt === undefined ? {} : { expiresAt }),
  },
  roles: {},
  sections: [{ id: "s1", title: "Opening" }],
  lines: [{ id: 1, section: "s1", role: "WM", gavels: 0, action: null, cipher: "c", plain: "p" }],
});

beforeEach(async () => {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
    request.onblocked = () => resolve();
  });
});

describe("storage lifecycle persistence", () => {
  it("persists an open import and exposes it after reopen", async () => {
    await saveMRAMDocument(doc());
    const listed = await listDocuments();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ lifecycleVersion: 1, expiresAt: null });
  });

  it("persists a closed import with its exact expiration boundary", async () => {
    const expiresAt = "2099-01-01T00:00:00.000Z";
    await saveMRAMDocument(doc(expiresAt));
    expect((await listDocuments())[0]).toMatchObject({ lifecycleVersion: 1, expiresAt });
  });

  it("rejects malformed and expired imports before creating records", async () => {
    await expect(saveMRAMDocument(doc("not-a-date"))).rejects.toThrow(/invalid/i);
    await expect(saveMRAMDocument(doc("2000-01-01T00:00:00.000Z"))).rejects.toThrow(/expired/i);
    expect(await listDocuments()).toEqual([]);
  });

  it("keeps legacy records readable and without invented lifecycle metadata", async () => {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(DOCUMENTS_STORE, "readwrite").objectStore(DOCUMENTS_STORE).put({
        id: "legacy", title: "Legacy", createdAt: "2020-01-01T00:00:00.000Z", sectionCount: 0, isMRAM: true,
      });
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve();
    });
    db.close();
    expect(await listDocuments()).toEqual([expect.objectContaining({ id: "legacy" })]);
    expect(await listDocuments()).not.toEqual([expect.objectContaining({ lifecycleVersion: expect.anything() })]);
  });
});
