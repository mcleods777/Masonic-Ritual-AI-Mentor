"use client";

import { useEffect, useState } from "react";
import { getDocumentLifecycle } from "@/lib/document-lifecycle";
import style from "./lodge.module.css";
import Link from "next/link";
import RitualLibrary from "@/components/RitualLibrary";
import { listDocuments, type StoredDocument } from "@/lib/storage";

export default function HomePage() {
  const [documents, setDocuments] = useState<StoredDocument[]>([]);
  const [loading, setLoading] = useState(true);

  const [added, setAdded] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    listDocuments()
      .then(setDocuments)
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, []);

  const library = documents.map(doc => ({doc, status: getDocumentLifecycle(doc)}));
  const ready = library.some(({status}) => status === "active" || status === "unknown");
  return (
    <div className={style.study}>
      <section className={style.arch}>
        <p>Masonic Ritual Mentor</p>
        <h1>{loading ? "Your study" : ready ? "Return to practice" : "Begin your practice"}</h1>
        {failed ? <div role="alert">Library unavailable. Reload to try again.</div> : loading ?
          <div role="status">Opening your library…</div> : ready ? (
          <Link href="/practice">Choose a ritual →</Link>
        ) : <a href="#rituals">Get started →</a>}
      </section>
      <div id="rituals" className="scroll-mt-24" />
      {!loading && !failed && <RitualLibrary documents={documents} onSaved={() => {
        listDocuments().then(next => {
          setDocuments(next);
          setAdded(true);
          document.getElementById("practice-library")?.scrollIntoView?.({ block: "start" });
        }).catch(() => setFailed(true));
      }} />}
      <h2 id="practice-library" className="scroll-mt-24">Practice library</h2>
      {added && <p role="status">Added to this browser. Choose a ritual below to rehearse.</p>}
      {library.length > 0 && <div className={style.library}>
        {library.map(({ doc, status }) => {
          const [degree, ...rest] = doc.title.split(" - ");
          const ceremony = rest.join(" - ");
          const details = <>
            {ceremony && <span className={style.degree}>{degree}</span>}
            <h3>{ceremony || doc.title}</h3>
            <small>{doc.sectionCount} {doc.sectionCount === 1 ? "section" : "sections"} · {new Date(doc.createdAt).toLocaleDateString()}</small>
          </>;
          if (status === "expired" || status === "invalid") {
            return <article key={doc.id} className={style.card}>
              {details}<strong>{status === "expired" ? "Expired" : "Invalid"}</strong>
            </article>;
          }
          return <Link key={doc.id} className={style.card} aria-label={`Practice ${doc.title}`}
            href={`/practice?doc=${encodeURIComponent(doc.id)}`}>
            {details}<span className={style.practice}>Practice →</span>
          </Link>;
        })}
      </div>}
      {!loading && !failed && !library.length && <p>Add a lodge package or import a .mram file to start practicing.</p>}
      <nav aria-label="Study tools">
        <Link href="/upload">Import files</Link><Link href="/practice">Practice</Link>
        <Link href="/progress">Progress</Link><Link href="/walkthrough">Guide</Link>
      </nav>
      <p>Imported files are encrypted on this device. Cloud voices and transcription can send text or audio to external providers. <Link href="/walkthrough#privacy">Privacy details</Link></p>
    </div>
  );
}
