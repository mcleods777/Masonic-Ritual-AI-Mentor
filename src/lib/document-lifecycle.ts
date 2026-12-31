export interface DocumentLifecycleMetadata {
  lifecycleVersion?: number;
  expiresAt?: string | null;
}

export type DocumentLifecycle = "unknown" | "active" | "expired" | "invalid";

/** Classifies lifecycle metadata without mutating the document or storage. */
export function getDocumentLifecycle(
  doc: DocumentLifecycleMetadata,
): DocumentLifecycle {
  const hasVersion = Object.prototype.hasOwnProperty.call(doc, "lifecycleVersion");
  const hasExpiration = Object.prototype.hasOwnProperty.call(doc, "expiresAt");

  if (!hasVersion && !hasExpiration) return "unknown";
  if (doc.lifecycleVersion !== 1 || !hasExpiration) return "invalid";
  if (doc.expiresAt === null) return "active";
  if (typeof doc.expiresAt !== "string" || !doc.expiresAt) return "invalid";

  const expiresAt = new Date(doc.expiresAt);
  if (Number.isNaN(expiresAt.getTime())) return "invalid";
  return expiresAt.getTime() <= Date.now() ? "expired" : "active";
}

/** Background voice prefetch has no document deadline. Keep timed material
 * in the practice path, where active playback is unmounted at expiration. */
export function canBackgroundPrefetch(doc: DocumentLifecycleMetadata): boolean {
  const state = getDocumentLifecycle(doc);
  return state === "unknown" || (state === "active" && doc.expiresAt === null);
}
