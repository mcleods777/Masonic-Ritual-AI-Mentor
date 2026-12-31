"use client";

import { useState, useCallback, useRef } from "react";
import { unzip } from "fflate";
import { decryptMRAM, isMRAMFile, MRAMExpiredError } from "@/lib/mram-format";
import { saveMRAMDocuments } from "@/lib/storage";

// iOS Files lets users pick a .zip directly instead of navigating into it.
// If the upload looks like a zip (PK header), unzip in-browser and pull the
// first .mram entry out so the user doesn't have to extract on-device.
function isZip(data: ArrayBuffer): boolean {
  const b = new Uint8Array(data, 0, Math.min(4, data.byteLength));
  return b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
}

async function extractMRAMsFromZip(data: ArrayBuffer): Promise<ArrayBuffer[]> {
  const entries = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(new Uint8Array(data), (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });

  const mramEntries = Object.entries(entries)
    .filter(([name, bytes]) => {
      if (!name.toLowerCase().endsWith(".mram")) return false;
      if (name.startsWith("__MACOSX/") || name.includes("/._")) return false;
      return bytes.length > 0;
    })
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);

  if (mramEntries.length === 0) {
    throw new Error(
      "This zip file does not contain a .mram ritual file. Make sure you're uploading the zip from your lodge."
    );
  }

  return mramEntries.map(([, bytes]) => {
    const out = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(out).set(bytes);
    return out;
  });
}

interface DocumentUploadProps {
  packageSource?: { digest: string; count: number; download: () => Promise<File> };
  onDocumentSaved: (
    docId: string,
    title: string,
    sectionCount: number,
    batchCount?: number
  ) => void;
}

type UploadStage = "idle" | "passphrase" | "processing";

export default function DocumentUpload({ onDocumentSaved, packageSource }: DocumentUploadProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [stage, setStage] = useState<UploadStage>("idle");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [passphrase, setPassphrase] = useState("");

  const fileDataRef = useRef<ArrayBuffer[] | null>(null);
  const passphraseInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const processFile = useCallback(
    async (file: File) => {
      setError(null);
      setProgress("Reading file...");

      try {
        const raw = await file.arrayBuffer();

        // iPhone users often pick the .zip we send instead of navigating into it.
        // Auto-extract so they don't have to know the difference. A single zip
        // may contain multiple .mram files (e.g. all 4 sections of a degree) —
        // unlock once with the shared passphrase, decrypt them all.
        let buffers: ArrayBuffer[];
        if (isZip(raw)) {
          setProgress("Extracting zip...");
          buffers = await extractMRAMsFromZip(raw);
        } else {
          buffers = [raw];
        }

        const firstInvalid = buffers.find((buf) => !isMRAMFile(buf));
        if (firstInvalid) {
          const bytes = new Uint8Array(firstInvalid);
          const first4Hex = Array.from(bytes.slice(0, 4))
            .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
            .join(" ");
          const first4Ascii = Array.from(bytes.slice(0, 4))
            .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : "·"))
            .join("");

          let hint = "";
          if (first4Hex.startsWith("50 4B")) {
            hint =
              " It looks like you uploaded a nested .zip file. Tap the zip in Files first to extract it, then upload the .mram inside.";
          } else if (first4Hex === "EF BB BF EF" || first4Hex.startsWith("EF BB BF")) {
            hint =
              " The file appears to have been opened and re-saved as text. Re-download the original .mram file without opening it first.";
          } else if (bytes.length === 0) {
            hint =
              " The file is empty. If it's stored in iCloud, open Files and tap the file once to download it before uploading.";
          }

          setError(
            `This is not a valid .mram ritual file.${hint}\n\nFile: ${file.name} (${file.size} bytes)\nStarts with: ${first4Hex}  "${first4Ascii}"`
          );
          setStage("idle");
          setProgress(null);
          return;
        }

        if (packageSource && buffers.length !== packageSource.count) {
          throw new Error("Package contents do not match. Contact your lodge.");
        }
        // Store file data and prompt for passphrase
        fileDataRef.current = buffers;
        setStage("passphrase");
        setProgress(null);
        // Focus passphrase input after render
        setTimeout(() => passphraseInputRef.current?.focus(), 100);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Failed to read file."
        );
        setStage("idle");
        setProgress(null);
      }
    },
    [packageSource]
  );

  const handleDecrypt = useCallback(async () => {
    const buffers = fileDataRef.current;
    if (!buffers || buffers.length === 0 || !passphrase) return;

    setStage("processing");
    setError(null);

    const total = buffers.length;
    const isBatch = total > 1;

    try {
      const decrypted = [];

      for (let i = 0; i < total; i++) {
        const label = isBatch ? `(${i + 1} of ${total}) ` : "";
        setProgress(`${label}Decrypting ritual file...`);
        const mramDoc = await decryptMRAM(buffers[i], passphrase);
        decrypted.push(mramDoc);
      }

      setProgress(isBatch ? `Found ${total} rituals. Encrypting and saving...` : "Encrypting and saving...");
      const ids = packageSource
        ? await saveMRAMDocuments(decrypted, packageSource.digest)
        : await saveMRAMDocuments(decrypted);
      const saved = decrypted.map((mramDoc, i) => ({
        docId: ids[i],
        title: `${mramDoc.metadata.degree} - ${mramDoc.metadata.ceremony}`,
        sectionCount: mramDoc.lines.length,
      }));

      setProgress(null);
      setPassphrase("");
      fileDataRef.current = null;
      setStage("idle");

      const first = saved[0];
      onDocumentSaved(
        first.docId,
        isBatch ? `${total} rituals` : first.title,
        isBatch ? saved.reduce((sum, d) => sum + d.sectionCount, 0) : first.sectionCount,
        isBatch ? total : undefined
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to decrypt file. Check your passphrase and try again."
      );
      // An expired file won't be fixed by re-typing the passphrase — bounce the
      // user back to the upload screen so they can request a fresh file from
      // their lodge. All other errors keep them on the passphrase screen so
      // they can retry a typo.
      if (err instanceof MRAMExpiredError) {
        fileDataRef.current = null;
        setPassphrase("");
        setStage("idle");
      } else {
        setStage("passphrase");
      }
      setProgress(null);
    }
  }, [passphrase, onDocumentSaved, packageSource]);

  const handleCancel = useCallback(() => {
    fileDataRef.current = null;
    setPassphrase("");
    setStage("idle");
    setError(null);
    setProgress(null);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files[0];
      if (file) processFile(file);
    },
    [processFile]
  );

  const handleFileInput = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) processFile(file);
    },
    [processFile]
  );

  if (packageSource && stage !== "passphrase") {
    if (stage === "processing") return <p role="status">{progress}</p>;
    return <>
      {error && <p role="alert">{error}</p>}
      <button type="button" className="mt-3 min-h-12 rounded bg-[var(--brass)] px-4 py-2 font-semibold text-zinc-950"
        onClick={async () => {
          setError(null);
          setStage("processing");
          setProgress("Getting your encrypted package…");
          try { await processFile(await packageSource.download()); }
          catch {
            setError("Could not get this package. Check your connection or sign in again.");
            setStage("idle");
            setProgress(null);
          }
        }}>Add to My Library</button>
    </>;
  }

  // Passphrase entry stage
  if (stage === "passphrase") {
    return (
      <div className="bg-[#091626] rounded-xl border border-slate-700 p-3 sm:p-6 text-center space-y-4">
        <div className="w-16 h-16 mx-auto rounded-full bg-amber-500/10 flex items-center justify-center">
          <svg
            className="w-8 h-8 text-amber-500"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
            />
          </svg>
        </div>

        <div>
          <h3 className="text-lg font-semibold text-zinc-200">
            Enter Lodge Passphrase
          </h3>
          <p className="text-sm text-zinc-500 mt-2">
            This ritual file is encrypted. Enter the passphrase provided by your lodge to unlock it.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleDecrypt();
          }}
          className="max-w-sm mx-auto space-y-4"
        >
          <input
            ref={passphraseInputRef}
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            aria-label="Lodge passphrase"
            placeholder="Lodge passphrase"
            className="w-full px-4 py-3 bg-zinc-800 border border-zinc-700 rounded-lg text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-amber-500 text-center"
            autoComplete="off"
          />
          <div className="flex flex-wrap gap-3 justify-center">
            <button
              type="submit"
              disabled={!passphrase.trim()}
              className="px-4 py-3 bg-[var(--brass)] hover:bg-[#ffda97] disabled:bg-zinc-700 disabled:text-zinc-300 text-zinc-950 rounded-lg font-medium transition-colors"
            >
              Unlock
            </button>
            <button
              type="button"
              onClick={handleCancel}
              className="px-6 py-3 bg-zinc-700 hover:bg-zinc-600 text-zinc-300 rounded-lg font-medium transition-colors"
            >
              Cancel
            </button>
          </div>
        </form>

        {error && (
          <div role="alert" className="mt-4 p-3 bg-red-900/50 border border-red-700 rounded-lg text-red-300 text-sm">
            {error}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`
        border-2 border-dashed rounded-xl p-12 text-center transition-all
        ${isDragging
          ? "border-amber-500 bg-amber-500/10"
          : "border-zinc-700 hover:border-zinc-500 bg-zinc-900/50"
        }
        ${stage === "processing" ? "pointer-events-none opacity-70" : "cursor-pointer"}
      `}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
      onClick={() => {
        if (stage !== "processing") {
          document.getElementById("file-input")?.click();
        }
      }}
    >
      {/* iOS may disable unknown extensions. Validate the bytes in processFile instead. */}
      <input
        ref={fileInputRef}
        id="file-input"
        type="file"
        className="hidden"
        onClick={(e) => e.stopPropagation()}
        onChange={handleFileInput}
      />

      {stage === "processing" ? (
        <div className="space-y-4">
          <div className="w-12 h-12 mx-auto border-4 border-amber-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-zinc-300">{progress}</p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="w-16 h-16 mx-auto rounded-full bg-zinc-800 flex items-center justify-center">
            <svg
              className="w-8 h-8 text-amber-500"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
              />
            </svg>
          </div>
          <div>
            <p className="text-lg font-medium text-zinc-200">
              Drop your encrypted ritual file here
            </p>
            <p className="text-sm text-zinc-500 mt-1">
              Choose a .mram file or a ZIP containing one or more .mram files.
            </p>
            <p className="text-sm text-slate-300 mt-2">
              iPhone or iPad: Tap Share → Save to Files on the attachment. Then tap Choose file below and browse to the saved file. No need to unzip it.
            </p>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                fileInputRef.current?.click();
              }}
              className="lodge-action mt-3 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-900 text-zinc-200 rounded-lg font-medium"
            >
              Choose file
            </button>
            <p className="text-xs text-zinc-600 mt-2">
              Files are encrypted here. Cloud speech features can send text or audio to a provider.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="mt-4 p-3 bg-red-900/50 border border-red-700 rounded-lg text-red-300 text-sm whitespace-pre-line text-left">
          {error}
        </div>
      )}
    </div>
  );
}
