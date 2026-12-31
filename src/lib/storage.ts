/**
 * Encrypted IndexedDB storage for ritual documents.
 * All ritual text stays on the user's device, encrypted at rest.
 *
 * v2: Supports .mram files with separate cipher/plain text per line.
 *     Cipher text (user-facing) and plain text (AI-facing) are stored
 *     in separate encrypted fields so they never accidentally cross contexts.
 */

import { libraryDocumentId } from "./library-package";
import type { MRAMDocument } from "./mram-format";
import { mramToSections, mramToPlainText } from "./mram-format";
import {
  openDB,
  DOCUMENTS_STORE,
  SECTIONS_STORE,
} from "./idb-schema";
import { encrypt, decrypt } from "./storage-crypto";
import { getDocumentLifecycle, type DocumentLifecycleMetadata } from "./document-lifecycle";

// ============================================================
// Document storage API
// ============================================================

export interface StoredDocument extends DocumentLifecycleMetadata {
  id: string;
  title: string;
  createdAt: string;
  sectionCount: number;
  isMRAM: boolean;
}

interface StoredDocumentRecord extends DocumentLifecycleMetadata {
  id: string;
  title: string;
  rawTextCipher: ArrayBuffer;
  rawTextIv: Uint8Array;
  createdAt: string;
  sectionCount: number;
  isMRAM: boolean;
}

interface StoredSectionRecord {
  id: string;
  documentId: string;
  degree: string;
  sectionName: string;
  speaker: string | null;
  // Plain text (for AI, comparison, TTS)
  textCipher: ArrayBuffer;
  textIv: Uint8Array;
  // Cipher text (for display to user) — only present for .mram documents
  cipherTextCipher?: ArrayBuffer;
  cipherTextIv?: Uint8Array;
  order: number;
  gavels: number;
  action: string | null;
  /** Gemini style tag for this line (v2+ .mram files). */
  style?: string;
  /** Pre-rendered Opus audio for this line, encrypted base64 bytes split
   *  into ciphertext + iv the same way plain/cipher text are (v3+ files). */
  audioCipher?: ArrayBuffer;
  audioIv?: Uint8Array;
}

function assertReadableLifecycle(doc: DocumentLifecycleMetadata): void {
  const lifecycle = getDocumentLifecycle(doc);
  if (lifecycle === "expired") throw new Error("Document has expired");
  if (lifecycle === "invalid") throw new Error("Invalid document lifecycle metadata");
}

/**
 * Save an MRAM document to IndexedDB with encryption.
 * Cipher text and plain text are encrypted into separate fields.
 */
interface PreparedImport {
  id: string;
  document: StoredDocumentRecord;
  sections: StoredSectionRecord[];
}

async function prepareImport(mramDoc: MRAMDocument, sourceId?: string): Promise<PreparedImport> {
  const expiresAt = mramDoc.metadata.expiresAt ?? null;
  assertReadableLifecycle({ lifecycleVersion: 1, expiresAt });
  const id = sourceId ?? crypto.randomUUID();
  const sourceSections = mramToSections(mramDoc);
  const { ciphertext: rawTextCipher, iv: rawTextIv } = await encrypt(mramToPlainText(mramDoc));
  const sections: StoredSectionRecord[] = [];

  for (const section of sourceSections) {
    const { ciphertext: textCipher, iv: textIv } = await encrypt(section.text);
    const { ciphertext: cipherTextCipher, iv: cipherTextIv } = await encrypt(section.cipherText);
    let audioCipher: ArrayBuffer | undefined;
    let audioIv: Uint8Array | undefined;
    if (section.audio) {
      const encrypted = await encrypt(section.audio);
      audioCipher = encrypted.ciphertext;
      audioIv = encrypted.iv;
    }
    sections.push({
      id: `${id}-${section.id}`, documentId: id, degree: section.degree,
      sectionName: section.sectionName, speaker: section.speaker, textCipher, textIv,
      cipherTextCipher, cipherTextIv, order: section.order, gavels: section.gavels,
      action: section.action, ...(section.style ? { style: section.style } : {}),
      ...(audioCipher && audioIv ? { audioCipher, audioIv } : {}),
    });
  }

  // Async encryption can cross the expiration boundary; do not commit stale data.
  assertReadableLifecycle({ lifecycleVersion: 1, expiresAt });
  return {
    id,
    document: {
      id, title: `${mramDoc.metadata.degree} - ${mramDoc.metadata.ceremony}`,
      rawTextCipher, rawTextIv, createdAt: new Date().toISOString(),
      sectionCount: sections.length, isMRAM: true, lifecycleVersion: 1, expiresAt,
    },
    sections,
  };
}

async function commitImports(imports: PreparedImport[], preserveExisting = false): Promise<string[]> {
  const db = await openDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([DOCUMENTS_STORE, SECTIONS_STORE], "readwrite");
      let failure: unknown;
      let abortRequested = false;
      const abort = () => {
        if (abortRequested) return;
        abortRequested = true;
        try { tx.abort(); } catch (error) { failure ??= error; }
      };
      tx.oncomplete = () => {
        if (failure) reject(failure);
        else resolve();
      };
      tx.onerror = () => {
        failure ??= tx.error ?? new Error("IndexedDB transaction failed");
        abort();
      };
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("IndexedDB transaction aborted"));

      try {
        // Preparation and database opening are asynchronous; every item must
        // still be readable at the single commit boundary.
        for (const item of imports) assertReadableLifecycle(item.document);
        const documents = tx.objectStore(DOCUMENTS_STORE);
        const sections = tx.objectStore(SECTIONS_STORE);
        for (const item of imports) {
          const insert = () => {
            documents.put(item.document);
            for (const section of item.sections) sections.put(section);
          };
          if (!preserveExisting) {
            insert();
            continue;
          }
          // Check inside the same transaction so concurrent tabs cannot replace a saved copy.
          const check = documents.getKey(item.id);
          check.onsuccess = () => {
            try { if (check.result === undefined) insert(); }
            catch (error) { failure = error; abort(); }
          };
        }
      } catch (error) {
        failure = error;
        abort();
      }
    });
    return imports.map(({ id }) => id);
  } finally {
    db.close();
  }
}

export async function saveMRAMDocuments(mramDocs: MRAMDocument[], digest?: string): Promise<string[]> {
  if (mramDocs.length === 0) return [];
  const imports = await Promise.all(mramDocs.map((doc, index) =>
    prepareImport(doc, digest ? libraryDocumentId(digest, index) : undefined)));
  return commitImports(imports, !!digest);
}

export async function saveMRAMDocument(mramDoc: MRAMDocument): Promise<string> {
  const [id] = await saveMRAMDocuments([mramDoc]);
  return id;
}

/**
 * Section data returned to the UI — includes both cipher and plain text.
 */
export interface RitualSectionWithCipher {
  id: string;
  degree: string;
  sectionName: string;
  speaker: string | null;
  text: string;        // Plain text (for comparison, TTS, AI)
  cipherText: string;  // Cipher text (for display to user)
  order: number;
  gavels: number;
  action: string | null;
  /** Gemini 3.1 Flash TTS audio tag (v2+ .mram files). Undefined on v1. */
  style?: string;
  /** Pre-rendered Opus audio for this line, base64. v3+ .mram files only.
   *  When present, the Gemini playback path uses this directly and skips
   *  the /api/tts/gemini call. */
  audio?: string;
}

/**
 * List all stored documents (metadata only, no decryption)
 */
export async function listDocuments(): Promise<StoredDocument[]> {
  const db = await openDB();
  const docs = await new Promise<StoredDocument[]>((resolve, reject) => {
    const tx = db.transaction(DOCUMENTS_STORE, "readonly");
    const store = tx.objectStore(DOCUMENTS_STORE);
    const request = store.getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      resolve(
        (request.result as StoredDocumentRecord[]).map((d) => ({
          id: d.id,
          title: d.title,
          createdAt: d.createdAt,
          sectionCount: d.sectionCount,
          isMRAM: d.isMRAM || false,
          ...(Object.prototype.hasOwnProperty.call(d, "lifecycleVersion")
            ? { lifecycleVersion: d.lifecycleVersion } : {}),
          ...(Object.prototype.hasOwnProperty.call(d, "expiresAt")
            ? { expiresAt: d.expiresAt } : {}),
        }))
      );
    };
  });
  db.close();
  return docs;
}

/**
 * Get sections for a document (decrypted) — returns both cipher and plain text.
 */
export async function getDocumentSections(documentId: string): Promise<RitualSectionWithCipher[]> {
  const db = await openDB();
  const document = await new Promise<StoredDocumentRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(DOCUMENTS_STORE, "readonly");
    const request = tx.objectStore(DOCUMENTS_STORE).get(documentId);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result as StoredDocumentRecord | undefined);
  });
  if (!document) {
    db.close();
    throw new Error("Document not found");
  }
  try { assertReadableLifecycle(document); } catch (error) { db.close(); throw error; }

  const records = await new Promise<StoredSectionRecord[]>((resolve, reject) => {
    const tx = db.transaction(SECTIONS_STORE, "readonly");
    const store = tx.objectStore(SECTIONS_STORE);
    const index = store.index("documentId");
    const request = index.getAll(documentId);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result as StoredSectionRecord[]);
  });
  db.close();

  // Decrypt each section
  const sections: RitualSectionWithCipher[] = [];
  for (const record of records) {
    assertReadableLifecycle(document);
    const text = await decrypt(record.textCipher, record.textIv);

    // Decrypt cipher text if available (MRAM docs), otherwise use plain text
    let cipherText = text;
    if (record.cipherTextCipher && record.cipherTextIv) {
      cipherText = await decrypt(record.cipherTextCipher, record.cipherTextIv);
    }

    // Decrypt the pre-rendered audio if it was baked at build time (v3+).
    let audio: string | undefined;
    if (record.audioCipher && record.audioIv) {
      audio = await decrypt(record.audioCipher, record.audioIv);
    }
    // Re-check after asynchronous decryption so a document cannot become
    // readable merely because decryption started before its deadline.
    assertReadableLifecycle(document);

    sections.push({
      id: record.id,
      degree: record.degree,
      sectionName: record.sectionName,
      speaker: record.speaker,
      text,
      cipherText,
      order: record.order,
      gavels: record.gavels ?? 0,
      action: record.action ?? null,
      ...(record.style ? { style: record.style } : {}),
      ...(audio ? { audio } : {}),
    });
  }

  return sections.sort((a, b) => a.order - b.order);
}

/**
 * Get full document plain text only (decrypted) — for AI context.
 * NEVER returns cipher text.
 */
export async function getDocumentPlainText(documentId: string): Promise<string> {
  const db = await openDB();
  const record = await new Promise<StoredDocumentRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(DOCUMENTS_STORE, "readonly");
    const store = tx.objectStore(DOCUMENTS_STORE);
    const request = store.get(documentId);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result as StoredDocumentRecord | undefined);
  });
  db.close();

  if (!record) throw new Error("Document not found");
  assertReadableLifecycle(record);
  const text = await decrypt(record.rawTextCipher, record.rawTextIv);
  assertReadableLifecycle(record);
  return text;
}

/**
 * Delete a document and all its sections
 */
export async function deleteDocument(documentId: string): Promise<void> {
  const db = await openDB();

  // Delete document
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DOCUMENTS_STORE, "readwrite");
    const store = tx.objectStore(DOCUMENTS_STORE);
    const request = store.delete(documentId);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
  });

  // Delete sections
  const sections = await new Promise<StoredSectionRecord[]>((resolve, reject) => {
    const tx = db.transaction(SECTIONS_STORE, "readonly");
    const store = tx.objectStore(SECTIONS_STORE);
    const index = store.index("documentId");
    const request = index.getAll(documentId);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result as StoredSectionRecord[]);
  });

  for (const section of sections) {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SECTIONS_STORE, "readwrite");
      const store = tx.objectStore(SECTIONS_STORE);
      const request = store.delete(section.id);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve();
    });
  }

  db.close();
}
