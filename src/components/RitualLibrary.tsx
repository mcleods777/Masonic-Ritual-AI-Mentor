"use client";

import { useEffect, useState } from "react";
import { fetchApi } from "@/lib/api-fetch";
import { libraryDocumentId, type LibraryPackage } from "@/lib/library-package";
import type { StoredDocument } from "@/lib/storage";
import DocumentUpload from "./DocumentUpload";

async function download(item: LibraryPackage) {
  const response = await fetchApi(`/api/library?id=${encodeURIComponent(item.id)}`, { cache: "no-store" });
  if (!response.ok || !response.body) throw new Error("Unavailable");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(item.bytes);
  let offset = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (offset + value.length > bytes.length) {
      await reader.cancel();
      throw new Error("Unexpected package size");
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  if (offset !== bytes.length) throw new Error("Incomplete package");
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
  if (digest !== item.sha256) throw new Error("Package changed");
  return new File([bytes], "package.zip", { type: "application/zip" });
}

export default function RitualLibrary({ documents, onSaved }: {
  documents: StoredDocument[];
  onSaved: () => void;
}) {
  const [items, setItems] = useState<LibraryPackage[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetchApi("/api/library", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("Unavailable");
        const data = await response.json();
        if (!controller.signal.aborted) setItems(data);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);
  if (failed) return <p>Could not check for new packages. <button className="min-h-11 underline" onClick={() => {
    setFailed(false);
    setAttempt(n => n + 1);
  }}>Retry</button></p>;
  const ids = new Set(documents.map(d => d.id));
  const available = items.filter(item => Array.from({ length: item.count }, (_, i) =>
    libraryDocumentId(item.sha256, i)).some(id => !ids.has(id)));
  if (!available.length) return null;
  return <section aria-label="My Ritual Library">
    <h2>My Ritual Library</h2>
    <p>From your lodge. Unlock once on this browser. Use a personal device.</p>
    {available.map(item => <article key={item.id} className="mt-3 rounded-lg border border-[#967044] bg-[#102238] p-4 [overflow-wrap:anywhere]">
      <h3 className="font-serif text-2xl text-[#fff4df]">{item.title}</h3>
      <p>{item.count} {item.count === 1 ? "ritual" : "rituals"} · {(item.bytes / 1048576).toFixed(1)} MB</p>
      <DocumentUpload packageSource={{ count: item.count, digest: item.sha256, download: () => download(item) }} onDocumentSaved={onSaved} />
    </article>)}
  </section>;
}
