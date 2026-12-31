// @vitest-environment node
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DB_NAME, DOCUMENTS_STORE, openDB } from "../idb-schema";
import { saveMRAMDocument, listDocuments, getDocumentPlainText, getDocumentSections } from "../storage";
import { getDocumentLifecycle } from "../document-lifecycle";
import type { MRAMDocument } from "../mram-format";
const fixture: MRAMDocument = { format: "MRAM", version: 1, metadata: { jurisdiction: "Synthetic", degree: "Test", ceremony: "Test", checksum: "", expiresAt: "2030-01-01T00:00:01.000Z" }, roles: { A: "Alpha" }, sections: [{ id: "s", title: "Synthetic" }], lines: [{ id: 1, section: "s", role: "A", gavels: 0, action: null, cipher: "S", plain: "Synthetic line" }] };
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
  await new Promise<void>((resolve, reject) => { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = () => resolve(); r.onerror = () => reject(r.error); r.onblocked = () => reject(new Error("leaked connection")); });
});
afterEach(() => vi.useRealTimers());

it("locks both encrypted read APIs after close/reopen at the exact deadline", async () => {
  const id = await saveMRAMDocument(fixture);
  expect((await getDocumentSections(id))[0].text).toBe("Synthetic line");
  expect(await getDocumentPlainText(id)).toContain("Synthetic line");
  vi.setSystemTime(new Date("2030-01-01T00:00:01Z"));
  await expect(getDocumentSections(id)).rejects.toThrow(/expired/i);
  await expect(getDocumentPlainText(id)).rejects.toThrow(/expired/i);
  expect(await listDocuments()).toHaveLength(1);
});

it("preserves malformed metadata in listing rather than laundering it into open or legacy access", async () => {
  const db = await openDB(); const tx = db.transaction(DOCUMENTS_STORE, "readwrite");
  tx.objectStore(DOCUMENTS_STORE).put({ id: "missing-expiry", lifecycleVersion: 1 });
  tx.objectStore(DOCUMENTS_STORE).put({ id: "missing-version", expiresAt: "2030-01-01T00:00:01.000Z" });
  await new Promise<void>((resolve) => { tx.oncomplete = () => resolve(); }); db.close();
  expect((await listDocuments()).map(getDocumentLifecycle)).toEqual(["invalid", "invalid"]);
});
