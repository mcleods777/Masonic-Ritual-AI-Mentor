// @vitest-environment node
// Integration acceptance: actual import/storage code and actual Web Crypto;
// only IndexedDB is emulated. No real documents or credentials are used.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MRAMDocument } from "../mram-format";
import { DB_NAME, openDB, DOCUMENTS_STORE, SECTIONS_STORE } from "../idb-schema";
import { getDocumentSections, listDocuments, saveMRAMDocument, saveMRAMDocuments } from "../storage";
import * as storageCrypto from "../storage-crypto";

it("does not duplicate package documents on repeat import", async () => {
  const digest = "a".repeat(64);
  const docs = [doc("First"), doc("Second")];
  const ids = await saveMRAMDocuments(docs, digest);
  expect(await saveMRAMDocuments(docs, digest)).toEqual(ids);
  expect(await listDocuments()).toHaveLength(2);
});

function doc(ceremony: string): MRAMDocument {
  return { format: "MRAM", version: 1,
    metadata: { jurisdiction: "QA", degree: "QA", ceremony, checksum: "" },
    roles: { WM: "Synthetic guide" }, sections: [{ id: "qa", title: "QA" }],
    lines: [
      { id: 1, section: "qa", role: "WM", gavels: 0, action: null, cipher: "A blue square.", plain: "A blue square." },
      { id: 2, section: "qa", role: "WM", gavels: 0, action: null, cipher: "A green circle.", plain: "A green circle." },
    ],
  };
}
beforeEach(async () => {
  await new Promise<void>((resolve, reject) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = () => resolve(); r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error("Test leaked an IndexedDB connection"));
  });
});
afterEach(() => vi.restoreAllMocks());

it("round-trips complete encrypted single and batch imports with real Web Crypto", async () => {
  const single = await saveMRAMDocument(doc("First"));
  const batch = await saveMRAMDocuments([doc("Second"), doc("Third")]);
  const ids = [single, ...batch];
  expect(new Set(ids).size).toBe(3);
  expect(await listDocuments()).toHaveLength(3);
  for (const id of ids) {
    expect((await getDocumentSections(id)).map(s => s.text)).toEqual(["A blue square.", "A green circle."]);
  }
  const db = await openDB();
  try {
    for (const store of [DOCUMENTS_STORE, SECTIONS_STORE]) {
      const records = await new Promise<unknown[]>((resolve, reject) => {
        const r = db.transaction(store).objectStore(store).getAll();
        r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
      });
      expect(JSON.stringify(records)).not.toContain("A blue square.");
      expect(JSON.stringify(records)).not.toContain("A green circle.");
    }
  } finally { db.close(); }
});

it("a second-line encryption failure leaves no partial document and preserves existing documents", async () => {
  const existing = await saveMRAMDocument(doc("Keep"));
  const original = storageCrypto.encrypt;
  let calls = 0;
  vi.spyOn(storageCrypto, "encrypt").mockImplementation(async (text) => {
    if (++calls === 4) throw new Error("Synthetic second-line encryption failure");
    return original(text);
  });
  await expect(saveMRAMDocument(doc("Reject"))).rejects.toThrow("Synthetic second-line");
  vi.restoreAllMocks();
  expect((await listDocuments()).map(d => d.id)).toEqual([existing]);
  expect(await getDocumentSections(existing)).toHaveLength(2);
});

it("failure preparing a later batch member persists none of that batch", async () => {
  const original = storageCrypto.encrypt;
  let calls = 0;
  vi.spyOn(storageCrypto, "encrypt").mockImplementation(async (text) => {
    if (++calls === 7) throw new Error("Synthetic batch encryption failure");
    return original(text);
  });
  await expect(saveMRAMDocuments([doc("First"), doc("Second")])).rejects.toThrow("Synthetic batch");
  expect(await listDocuments()).toEqual([]);
});
