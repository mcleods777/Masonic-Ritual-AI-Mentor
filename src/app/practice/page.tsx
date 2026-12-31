"use client";

import { useState, useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import RehearsalMode from "@/components/RehearsalMode";
import ListenMode from "@/components/ListenMode";
import {
  listDocuments,
  getDocumentSections,
  type StoredDocument,
  type RitualSectionWithCipher,
} from "@/lib/storage";

import { getDocumentLifecycle } from "@/lib/document-lifecycle";

type PracticeTab = "rehearsal" | "listen";

function PracticeContent() {
  const searchParams = useSearchParams();
  const docId = searchParams.get("doc");

  const [documents, setDocuments] = useState<StoredDocument[]>([]);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(docId);
  const [sections, setSections] = useState<RitualSectionWithCipher[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<PracticeTab>("rehearsal");

  // Check if document has multiple speakers (needed for rehearsal)
  const hasMultipleSpeakers = new Set(
    sections.filter((s) => s.speaker).map((s) => s.speaker)
  ).size > 1;

  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const [locked, setLocked] = useState(false);
  const selectedDocument = documents.find((d) => d.id === selectedDocId);

  // One load owns both metadata and sections; obsolete results cannot
  // attach an earlier document's plaintext to the new selection.
  useEffect(() => {
    let cancelled = false;
    const timeout = window.setTimeout(() => {
      cancelled = true;
      setLoadError(true);
      setLoading(false);
    }, 15000);
    async function load() {
      setLoading(true);
      setLoadError(false);
      setSections([]);
      try {
        const docs = await listDocuments();
        if (cancelled) return;
        setDocuments(docs);
        const id = selectedDocId ?? docs[0]?.id;
        if (id && id !== selectedDocId) { setSelectedDocId(id); return; }
        const current = docs.find((d) => d.id === id);
        if (!current) {
          if (id) setLoadError(true);
          return;
        }
        const state = getDocumentLifecycle(current);
        if (state === "expired" || state === "invalid") { setLocked(true); return; }
        setLocked(false);
        const loaded = await getDocumentSections(current.id);
        if (!cancelled) {
          const afterRead = getDocumentLifecycle(current);
          if (afterRead === "expired" || afterRead === "invalid") setLocked(true);
          else setSections(loaded);
        }
      } catch {
        if (!cancelled) setLoadError(true);
      } finally {
        window.clearTimeout(timeout);
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; window.clearTimeout(timeout); };
  }, [selectedDocId, reload]);

  // Unmount rehearsal/listening at expiry to trigger their audio, recording,
  // and preload cleanup. Recheck on resume after browser timer suspension.
  useEffect(() => {
    if (!selectedDocument) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      if (timer) clearTimeout(timer);
      const state = getDocumentLifecycle(selectedDocument);
      if (state === "expired" || state === "invalid") {
        setLocked(true);
        setSections([]);
        return;
      }
      if (selectedDocument.expiresAt) {
        const delay = new Date(selectedDocument.expiresAt).getTime() - Date.now();
        timer = setTimeout(check, Math.max(1, Math.min(delay, 2_147_483_647)));
      }
    };
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [selectedDocument]);

  if (loading) return <PracticeOpening />;
  if (loadError) return <PracticeOpening retry={() => setReload((n) => n + 1)} />;

  if (documents.length === 0) {
    return (
      <div className="lodge-room">
        <section className="lodge-entry">
          <span className="lodge-label">Masonic Ritual Mentor</span>
          <h1>Practice room</h1>
          <p>Open an encrypted ritual to rehearse your part or listen to the full dialogue.</p>
          <Link href="/upload" className="lodge-action">Upload Ritual</Link>
        </section>
        <div className="lodge-guide">
          <h2>First rehearsal</h2>
          <ol>
            <li>Import your .mram file and enter its passphrase.</li>
            <li>Choose your role and section.</li>
            <li>Speak your lines or type them from memory.</li>
          </ol>
          <Link href="/walkthrough">Open the practice guide →</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="practice-workspace lodge-room space-y-5">
      <div className="practice-header lodge-title flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="practice-eyebrow">Practice workspace</p>
            <p className="text-xs text-zinc-500 mt-1">Practice / {selectedDocument?.title}</p>
            <h1 className="mt-2 text-3xl font-bold text-zinc-100">{selectedDocument?.title}</h1>
            <p className="text-zinc-400 mt-2 max-w-2xl">
              {activeTab === "rehearsal"
                ? "Rehearse your part with the ceremony script in view."
                : "Listen through the ceremony with each officer clearly identified."}
            </p>
          </div>

        {documents.length > 1 && (
          <label className="document-switcher">
            <span>Switch document</span>
            <select
            aria-label="Switch ritual document"
            value={selectedDocId || ""}
            onChange={(e) => {
              setLoading(true);
              setSelectedDocId(e.target.value);
            }}
            className="px-4 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-zinc-200 text-sm focus:outline-none focus:border-amber-500 flex-shrink-0"
          >
            {documents.map((doc) => (
              <option key={doc.id} value={doc.id}>
                {doc.title}
              </option>
            ))}
          </select>
          </label>
          )}
          </div>
          </div>

          {selectedDocument && getDocumentLifecycle(selectedDocument) === "unknown" && (
        <div role="status" className="rounded-lg border border-amber-500/40 p-4 text-amber-200">
          Expiration unknown — re-import the original encrypted file to verify its policy. This legacy copy remains readable.
        </div>
      )}
      {locked && (
        <div role="alert" className="rounded-lg border border-red-500/40 p-4 space-y-3">
          <p>{selectedDocument && getDocumentLifecycle(selectedDocument) === "expired"
            ? "This document has expired. It is locked, not deleted."
            : "This document has invalid expiration metadata. It is locked, not deleted."}</p>
          <Link href="/upload" className="text-amber-300 underline">Upload a refreshed ritual</Link>
        </div>
      )}

      {/* Mode Toggle */}
      <div role="tablist" aria-label="Practice mode" className="practice-tabs flex bg-zinc-800/50 rounded-lg p-1 w-fit">
        <button
          role="tab"
          aria-selected={activeTab === "rehearsal"}
          onClick={() => setActiveTab("rehearsal")}
          className={`
            px-5 py-2 rounded-md text-sm font-medium transition-all
            ${activeTab === "rehearsal"
              ? "bg-amber-600 text-white shadow-sm"
              : "text-zinc-400 hover:text-zinc-200"}
          `}
        >
          <span className="flex items-center gap-2">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            Rehearsal
          </span>
        </button>
        <button
          role="tab"
          aria-selected={activeTab === "listen"}
          onClick={() => setActiveTab("listen")}
          className={`
            px-5 py-2 rounded-md text-sm font-medium transition-all
            ${activeTab === "listen"
              ? "bg-amber-600 text-white shadow-sm"
              : "text-zinc-400 hover:text-zinc-200"}
          `}
        >
          <span className="flex items-center gap-2">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.536 8.464a5 5 0 010 7.072M18.364 5.636a9 9 0 010 12.728M12 12h.01M9 10a3 3 0 016 0v4a3 3 0 01-6 0v-4z" />
            </svg>
            Listen
          </span>
        </button>
      </div>

      {locked ? null : sections.length > 0 ? (
        activeTab === "rehearsal" && hasMultipleSpeakers ? (
          <RehearsalMode key={selectedDocId} sections={sections} documentId={selectedDocId || undefined} documentTitle={documents.find(d => d.id === selectedDocId)?.title} />
        ) : activeTab === "rehearsal" && !hasMultipleSpeakers ? (
          <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-6 text-center">
            <p className="text-zinc-400">
              Rehearsal mode requires a document with multiple speaker roles.
              This document doesn&apos;t have distinct speaker prefixes.
            </p>
            <Link
              href="/upload"
              className="inline-block mt-4 px-6 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-lg font-medium transition-colors"
            >
              Upload a different ritual
            </Link>
          </div>
        ) : activeTab === "listen" && hasMultipleSpeakers ? (
          <ListenMode sections={sections} />
        ) : activeTab === "listen" && !hasMultipleSpeakers ? (
          <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-6 text-center">
            <p className="text-zinc-400">
              Listen mode requires a document with multiple speaker roles.
            </p>
            <Link
              href="/upload"
              className="inline-block mt-4 px-6 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-lg font-medium transition-colors"
            >
              Upload a different ritual
            </Link>
          </div>
        ) : null
      ) : (
        <div className="text-center py-12 text-zinc-500">
          <p>No sections found in this document.</p>
          <p className="text-sm mt-1">
            Try uploading a different file or check that the document is a valid .mram file.
          </p>
        </div>
      )}
    </div>
  );
}

function PracticeOpening({ retry }: { retry?: () => void }) {
  return (
    <div className="lodge-room">
      <section className="lodge-entry">
        <span className="lodge-label">Masonic Ritual Mentor</span>
        <h1>Practice room</h1>
        {retry ? <>
          <p role="alert">Unable to read local documents. Your stored data has not been deleted.</p>
          <button onClick={retry} className="lodge-action">Retry</button>
        </> : <>
          <p role="status">Opening your library on this device…</p>
          <a className="lodge-action" href="/practice">Reload practice</a>
        </>}
      </section>
    </div>
  );
}

export default function PracticePage() {
  return (
    <Suspense fallback={<PracticeOpening />}>
      <PracticeContent />
    </Suspense>
  );
}
