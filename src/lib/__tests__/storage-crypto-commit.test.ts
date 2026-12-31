// @vitest-environment node
import "fake-indexeddb/auto";
import { expect, it, vi } from "vitest";
import { encrypt } from "../storage-crypto";
import { SETTINGS_STORE } from "../idb-schema";
it("never returns ciphertext when key insertion succeeds but its transaction aborts", async () => {
  const original = IDBObjectStore.prototype.add;
  const spy = vi.spyOn(IDBObjectStore.prototype, "add").mockImplementation(function(this: IDBObjectStore, ...args: Parameters<typeof original>) {
    const result = original.apply(this, args);
    if (this.name === SETTINGS_STORE) result.addEventListener("success", () => this.transaction.abort());
    return result;
  });
  try { await expect(encrypt("synthetic-data")).rejects.toBeTruthy(); }
  finally { spy.mockRestore(); }
});
