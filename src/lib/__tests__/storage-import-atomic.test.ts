import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MRAMDocument } from "../mram-format";

const { encrypt } = vi.hoisted(() => ({
  encrypt: vi.fn(async (text: string) => ({
    ciphertext: new TextEncoder().encode(text).buffer,
    iv: new Uint8Array(12),
  })),
}));
const openControls = vi.hoisted(() => ({ openDelay: Promise.resolve() as Promise<void> }));
vi.mock("../idb-schema", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../idb-schema")>();
  return {
    ...actual,
    openDB: vi.fn(async () => {
      await openControls.openDelay;
      return actual.openDB();
    }),
  };
});
vi.mock("../storage-crypto", () => ({
  encrypt,
  decrypt: vi.fn(async (ciphertext: ArrayBuffer) => new TextDecoder().decode(ciphertext)),
}));

import { DB_NAME } from "../idb-schema";
import { listDocuments, saveMRAMDocument, saveMRAMDocuments } from "../storage";

const doc = (degree: string): MRAMDocument => ({
  format: "MRAM", version: 1,
  metadata: { jurisdiction: "Synthetic", degree, ceremony: "Opening", checksum: "" },
  roles: {}, sections: [{ id: "s", title: "Opening" }],
  lines: [{ id: 1, section: "s", role: "WM", gavels: 0, action: null, cipher: "cipher", plain: "plain" }],
});

beforeEach(async () => {
  encrypt.mockClear();
  openControls.openDelay = Promise.resolve();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
    request.onblocked = () => resolve();
  });
});

describe("atomic MRAM import", () => {
  it("does not leave a document when section encryption fails", async () => {
    encrypt.mockImplementationOnce(async (text: string) => ({ ciphertext: new TextEncoder().encode(text).buffer, iv: new Uint8Array(12) }));
    encrypt.mockRejectedValueOnce(new Error("synthetic encryption failure"));

    await expect(saveMRAMDocument(doc("EA"))).rejects.toThrow("synthetic encryption failure");
    expect(await listDocuments()).toEqual([]);
  });

  it("rejects a transaction abort even after requests have been queued", async () => {
    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...putArgs: Parameters<typeof originalPut>) {
      const request = originalPut.apply(this, putArgs);
      if (this.name === "documents" && this.transaction.mode === "readwrite") {
        request.addEventListener("success", () => this.transaction.abort());
      }
      return request;
    };
    try {
      await expect(saveMRAMDocument(doc("EA"))).rejects.toBeTruthy();
      expect(await listDocuments()).toEqual([]);
    } finally {
      IDBObjectStore.prototype.put = originalPut;
    }
  });

  it("aborts all queued writes when a later put throws synchronously and preserves prior data", async () => {
    const db = await import("../idb-schema").then(({ openDB }) => openDB());
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction("documents", "readwrite").objectStore("documents").put({
        id: "existing", title: "Existing", createdAt: "2020-01-01T00:00:00.000Z", sectionCount: 0, isMRAM: true,
      });
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve();
    });
    db.close();

    const originalPut = IDBObjectStore.prototype.put;
    let putCount = 0;
    IDBObjectStore.prototype.put = function (...putArgs: Parameters<typeof originalPut>) {
      putCount += 1;
      if (putCount === 2) throw new Error("synthetic synchronous put failure");
      return originalPut.apply(this, putArgs);
    };
    try {
      await expect(saveMRAMDocument(doc("EA"))).rejects.toThrow("synthetic synchronous put failure");
      expect(await listDocuments()).toEqual([expect.objectContaining({ id: "existing" })]);
    } finally {
      IDBObjectStore.prototype.put = originalPut;
    }
  });

  it("revalidates every prepared item after database open before queueing writes", async () => {
    const expiresAt = new Date(Date.now() + 10).toISOString();
    openControls.openDelay = new Promise<void>((resolve) => setTimeout(resolve, 50));
    const expiring = doc("EA");
    expiring.metadata.expiresAt = expiresAt;
    const pending = saveMRAMDocuments([expiring, doc("FC")]);
    await expect(pending).rejects.toThrow(/expired/i);
    expect(await listDocuments()).toEqual([]);
  });

  it("saves a multi-document batch and reuses the batch API for one document", async () => {
    const ids = await saveMRAMDocuments([doc("EA"), doc("FC")]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(await listDocuments()).toHaveLength(2);
    const singleId = await saveMRAMDocument(doc("MM"));
    expect(singleId).toEqual(expect.any(String));
    expect(await listDocuments()).toHaveLength(3);
  });
});
