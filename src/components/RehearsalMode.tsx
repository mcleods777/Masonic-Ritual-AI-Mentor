"use client";
import { getEncryptedBundles } from "@/lib/encrypted-history";

import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import Link from "next/link";
import { codedCue, soloPassages } from "@/lib/solo-passages";
import type { RitualSectionWithCipher } from "@/lib/storage";
import { cleanRitualText } from "@/lib/document-parser";
import { compareTexts, normalize, type ComparisonResult } from "@/lib/text-comparison";
import { chunkCue, resumePoint, splitLine } from "@/lib/line-practice";
import { getRoleIcon } from "./MasonicIcons";
import {
  createWebSpeechEngine,
  createWhisperEngine,
  isWebSpeechAvailable,
  isMediaRecorderAvailable,
  releaseSpeechResources,
  type STTEngine,
  type STTProvider,
} from "@/lib/speech-to-text";
import {
  speak,
  speakAsRole,
  assignVoicesToRoles,
  stopSpeaking,
  isTTSAvailable,
  getLastTTSError,
  clearLastTTSError,
  type RoleVoiceProfile,
} from "@/lib/text-to-speech";
import { playGavelKnocks, countGavelMarks, warmAudioContext } from "@/lib/gavel-sound";
import { preloadGeminiRitual } from "@/lib/tts-cloud";
import { keepScreenAwake, allowScreenSleep } from "@/lib/screen-wake-lock";
import { getRoleDisplayName, isRehearsalLineSpeaking } from "@/lib/ui-polish";
import {
  decideLineAction,
  planComparisonAction,
  DEFAULT_AUTO_ADVANCE_THRESHOLD,
  DEFAULT_AUTO_ADVANCE_BEAT_MS,
} from "@/lib/rehearsal-decision";
import DiffDisplay from "./DiffDisplay";
import ReferenceFeedback from "./ReferenceFeedback";
import {
  saveSession,
  type PracticeSession,
  type LineScore,
} from "@/lib/performance-history";

interface RehearsalModeProps {
  sections: RitualSectionWithCipher[];
  documentId?: string;
  documentTitle?: string;
}

// SAFETY-06: session step ceiling for advanceInternal. Default 200 exceeds
// the longest baked ritual's line count (~160). Resets on explicit user
// navigation (jumpToLine, startRehearsal) but NEVER on auto-advance — a
// runaway chain cannot reset its own counter. Belt-and-suspenders with
// the server-side 300/5min counter in /api/rehearsal-feedback (Plan 03).
const DEFAULT_MAX_SESSION_STEPS = 200;

/** Resolve MAX_SESSION_STEPS, honoring NEXT_PUBLIC_RITUAL_MAX_STEPS env override. */
export function resolveMaxSessionSteps(): number {
  const raw = process.env.NEXT_PUBLIC_RITUAL_MAX_STEPS;
  if (!raw) return DEFAULT_MAX_SESSION_STEPS;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_SESSION_STEPS;
}

/** Pure ceiling gate. Counter is pre-incremented; 201st call at default trips halt. */
export function checkStepCeiling(count: number, max: number): "allow" | "halt" {
  return count > max ? "halt" : "allow";
}

type RehearsalState =
  | "setup"         // Picking a role
  | "ready"           // Role picked, ready to start
  | "ai-speaking"     // AI is reading another officer's line
  | "user-turn"       // Waiting for user to recite
  | "listening"       // User is speaking (STT active)
  | "transcribing"    // Whisper: recording done, waiting for server transcript
  | "auto-checking"   // Browser STT auto-stopped — compute comparison
  | "checking"        // Showing accuracy for user's line (judging screen)
  | "auto-advancing"  // Accuracy >= threshold — show checkmark briefly then advance
  | "complete";       // Rehearsal finished

// Auto-advance threshold + beat duration are imported from rehearsal-decision.
// The actual routing is done by planComparisonAction, a pure function that's
// unit-tested directly.

function wordCount(text: string) {
  return normalize(text).split(/\s+/).filter(Boolean).length;
}

interface LineResult {
  sectionIndex: number;
  accuracy: number;
  comparison: ComparisonResult;
}

function WhisperWait({ seconds }: { seconds: number }) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const deadline = Date.now() + seconds * 1000;
    const timer = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setLeft(remaining);
      if (!remaining) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [seconds]);
  return <span role="timer">{left ? ` Retry in ${Math.floor(left / 60)}m ${left % 60}s.` : " You can retry now."}</span>;
}

export default function RehearsalMode({ sections: source, documentId, documentTitle }: RehearsalModeProps) {
  // Older imports may store the shared WM/Chaplain turn under Ch. Keep the
  // original script indices and audio; Listen still receives the source.
  const prayerIndex = useMemo(() => source.findIndex(line => {
    const context = `${documentTitle ?? ""} ${line.degree} ${line.sectionName}`;
    return /\b(?:entered apprentice|e\.?\s?a|first degree)\b/i.test(context) &&
      /\binitiation\b/i.test(context) && /^\W*vouchsafe\b/i.test(cleanRitualText(line.text));
  }), [source, documentTitle]);
  const script = useMemo(() => {
    if (prayerIndex < 0) return source;
    const master = source.find(line => line.speaker === "WM")?.speaker ??
      source.find(line => /^(wm|worshipfulmaster)$/i.test(line.speaker?.replace(/[.\s]/g, "") ?? ""))?.speaker;
    if (!master || source[prayerIndex].speaker === master) return source;
    const corrected = source.slice();
    corrected[prayerIndex] = { ...source[prayerIndex], speaker: master };
    return corrected;
  }, [source, prayerIndex]);
  const [revealed, setRevealed] = useState(false);
  // Setup state
  const [selectedRole, setSelectedRole] = useState<string | null>(null);
  const [rehearsalState, setRehearsalState] = useState<RehearsalState>("setup");
  const [currentIndex, setCurrentIndex] = useState(0);
  const [transcript, setTranscript] = useState("");
  const [currentComparison, setCurrentComparison] = useState<ComparisonResult | null>(null);
  const [lineResults, setLineResults] = useState<LineResult[]>([]);
  const [retrySeconds, setRetrySeconds] = useState<number>();

  const [sttError, setSttError] = useState<string | null>(null);
  const [inputMode, setInputMode] = useState<"voice" | "type">("voice");
  const preview = process.env.NODE_ENV === "development" && typeof location !== "undefined" &&
    ["http://localhost:3478", "http://127.0.0.1:3478"].includes(location.origin);
  const whisperUnavailable = preview && (process.env.NEXT_PUBLIC_LOCAL_WHISPER !== "1" ||
    location.origin !== "http://localhost:3478");
  const limited = sttError === "rate_limited" || sttError === "provider_rate_limited";
  const [sttProvider, setSTTProvider] = useState<STTProvider | "hybrid">(preview ? "browser" : "whisper");
  const [ttsToast, setTtsToast] = useState<string | null>(null);


  const captionRef = useRef<STTEngine | null>(null);
  const [captionFailed, setCaptionFailed] = useState(false);
  const stopCaptions = useCallback(() => {
    const captions = captionRef.current;
    captionRef.current = null;
    captions?.stop();
  }, []);
  const engineRef = useRef<STTEngine | null>(null);
  const sttProviderRef = useRef<STTProvider | "hybrid">(sttProvider);
  const transcriptRef = useRef<string>("");
  const voiceMapRef = useRef<Map<string, RoleVoiceProfile>>(new Map());
  const cancelledRef = useRef(false);
  const sttAttemptRef = useRef(0);
  const advanceGenRef = useRef(0); // generation counter to prevent overlapping advanceToLine chains
  // SAFETY-06: step-ceiling state (see MAX_SESSION_STEPS at module scope).
  const stepCountRef = useRef(0);
  const maxSessionStepsRef = useRef(resolveMaxSessionSteps());
  const scriptContainerRef = useRef<HTMLDivElement>(null);
  const startListeningRef = useRef<() => void>(() => {});
  const stopListeningRef = useRef<() => void>(() => { });
  const advanceInternalRef = useRef<((index: number, gen: number) => Promise<void>) | null>(null);

  useEffect(() => {
    sttProviderRef.current = sttProvider;
  }, [sttProvider]);
  const sessionStartRef = useRef<string>(new Date().toISOString());

  const [solo, setSolo] = useState(false);
  const passages = useMemo(() => soloPassages(script, selectedRole), [script, selectedRole]);
  // Preserve script order and original line numbers for history.
  const indices = useMemo(() => solo ? passages.flatMap(p => p.indices) : null, [solo, passages]);
  const sections = useMemo(() => indices ? indices.map(i => script[i]) : script, [indices, script]);
  const activePassage = indices && passages.find(p => p.indices.includes(indices[currentIndex]));
  const leadIn = activePassage?.cue != null ? script[activePassage.cue] : null;
  const preload = !solo && rehearsalState !== "setup" && rehearsalState !== "complete";

  // Extract unique roles from sections (only those with speaker lines)
  const availableRoles = useMemo(() => {
    // Only list roles that have at least one line with recitable text. This
    // excludes synthetic roles like CUE (structural branch markers with empty
    // text) and any speaker whose lines are 100% silent stage actions, so the
    // user can't pick a role with nothing to rehearse.
    const rolesWithSpokenText = new Set<string>();
    for (const section of script) {
      if (section.speaker && cleanRitualText(section.text).length > 0) {
        rolesWithSpokenText.add(section.speaker);
      }
    }
    return Array.from(rolesWithSpokenText);
  }, [script]);

  const [passed, setPassed] = useState<Set<number> | null>(null);
  const [historyError, setHistoryError] = useState(false);
  useEffect(() => {
    if (!documentId) return;
    let active = true;
    getEncryptedBundles().then(bundles => {
      if (!active) return;
      const restored = new Set<number>();
      for (const { session, lineScores } of bundles) {
        if (session.documentId !== documentId || !session.role) continue;
        for (const line of lineScores) {
          if (script[line.lineIndex]?.speaker === session.role &&
              (line.completed ?? line.accuracy >= DEFAULT_AUTO_ADVANCE_THRESHOLD)) {
            restored.add(line.lineIndex);
          }
        }
      }
      setPassed(previous => new Set([...restored, ...(previous ?? [])]));
    }).catch(() => { if (active) setHistoryError(true); });
    return () => { active = false; };
  }, [documentId, script]);

  // Build voice map when roles are known
  useEffect(() => {
    if (availableRoles.length > 0) {
      voiceMapRef.current = assignVoicesToRoles(availableRoles);
    }
  }, [availableRoles]);

  // Track whether the user is manually scrolling — suppress auto-scroll if so
  const userScrollingRef = useRef(false);
  const scrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const container = scriptContainerRef.current;
    if (!container) return;

    const handleScroll = () => {
      userScrollingRef.current = true;
      if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
      // Re-enable auto-scroll after 30 seconds of no manual scrolling
      // (long enough that users can browse the script freely)
      scrollTimeoutRef.current = setTimeout(() => {
        userScrollingRef.current = false;
      }, 30000);
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", handleScroll);
      if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
    };
  }, []);

  // Scroll current line into view (only if user isn't manually scrolling)
  useEffect(() => {
    if (userScrollingRef.current) return;
    const el = document.getElementById(`rehearsal-line-${currentIndex}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [currentIndex]);

  const currentSection = sections[currentIndex] || null;
  const [chunk, setChunk] = useState<number | null>(null);
  const [chunkPreview, setChunkPreview] = useState(false);
  const recalling = chunk !== null && !chunkPreview;
  const [prefix, setPrefix] = useState("");
  const fullLine = currentSection ? cleanRitualText(currentSection.text) : "";
  const chunks = useMemo(() => splitLine(fullLine), [fullLine]);
  // Build steps: A, B, AB, C, BC, D, CD, …
  const [building, setBuilding] = useState(false);
  const drillSteps = building ? chunks.length * 2 - 1 : chunks.length;
  // A single chunk or the pair AB already covers the whole line.
  const stepCount = drillSteps + (chunks.length > (building ? 2 : 1) ? 1 : 0);
  const entireLine = chunks.length > 1 && chunk === stepCount - 1;
  const part = chunk === null ? 0 : building ? Math.ceil(chunk / 2) : chunk;
  const together = building && chunk !== null && chunk > 0 && chunk % 2 === 0;
  const firstPart = entireLine ? 0 : together ? part - 1 : part;
  const target = chunk === null || entireLine ? fullLine : together
    ? chunks.slice(firstPart, part + 1).join(" ")
    : chunks[part] ?? fullLine;
  const resume = chunk === null && currentComparison ? resumePoint(transcript, currentComparison) : null;

  // Count how many of the user's lines exist in this ceremony
  // Store only an original script position, never the words or recording.
  const [bookmark, setBookmark] = useState<number | null>(null);
  const [bookmarkError, setBookmarkError] = useState(false);
  const bookmarkKey = documentId && selectedRole
    ? `mentor:place:v1:${documentId}:${availableRoles.indexOf(selectedRole)}` : null;
  useEffect(() => {
    try {
      const raw = bookmarkKey ? localStorage.getItem(bookmarkKey) : null;
      setBookmark(raw && /^\d+$/.test(raw) ? Number(raw) : null);
      setBookmarkError(false);
    } catch { setBookmark(null); setBookmarkError(true); }
  }, [bookmarkKey]);
  const markLine = useCallback((index: number) => {
    const original = indices?.[index] ?? index;
    const line = script[original];
    if (!bookmarkKey || !line || line.speaker !== selectedRole || !cleanRitualText(line.text) || passed?.has(original)) return;
    setBookmark(original);
    try {
      localStorage.setItem(bookmarkKey, String(original));
      setBookmarkError(false);
    } catch { setBookmarkError(true); }
  }, [bookmarkKey, indices, passed, script, selectedRole]);
  useEffect(() => {
    if (!bookmarkKey || bookmark === null || !passed?.has(bookmark)) return;
    try {
      if (localStorage.getItem(bookmarkKey) === String(bookmark)) localStorage.removeItem(bookmarkKey);
    } catch { setBookmarkError(true); }
    setBookmark(null);
  }, [bookmark, bookmarkKey, passed]);

  // History uses original script positions; solo rows have compact indices.
  // Keep restored credit out of session scores and checkpoint writes.
  const { done, resumeIndex, userLineCount, totalWords, savedWords } = useMemo(() => {
    const done = new Set<number>();
    const savedWords = new Set<string>();
    let resumeIndex = -1, userLineCount = 0, totalWords = 0;
    sections.forEach((line, i) => {
      if (!selectedRole || line.speaker !== selectedRole) return;
      const text = cleanRitualText(line.text);
      if (!text) return;
      const count = wordCount(text);
      totalWords += count;
      userLineCount++;
      if (passed?.has(indices?.[i] ?? i)) {
        done.add(i);
        for (let pos = 0; pos < count; pos++) savedWords.add(`${i}:${pos}`);
      } else if (resumeIndex < 0) resumeIndex = i;
    });
    return { done, resumeIndex, userLineCount, totalWords, savedWords };
  }, [sections, selectedRole, passed, indices]);

  const marked = bookmark !== null && selectedRole && script[bookmark]?.speaker === selectedRole &&
    !passed?.has(bookmark) && cleanRitualText(script[bookmark].text)
    ? (indices ? indices.indexOf(bookmark) : bookmark) : -1;

  // Coverage counts positions, not attempts: A, B, AB must never credit A or B twice.
  const [completedLines, setCompletedLines] = useState(() => new Set<number>());
  const [credited, setCredited] = useState(() => new Set<string>());
  const covered = useMemo(() => new Set([...savedWords, ...credited]).size, [savedWords, credited]);
  const percent = !totalWords ? 0 : covered === totalWords ? 100 :
    Math.min(99.9, Math.round(covered * 1000 / totalWords) / 10);
  const sessionIdRef = useRef("");
  const [saveError, setSaveError] = useState(false);
  const wordProgress = (
    <div className="space-y-2 pb-2">
      {bookmarkError && <p role="alert">This browser could not save your place.</p>}
      {saveError && <p role="alert">Progress could not be saved on this device.</p>}
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm tabular-nums">
        <span className="text-slate-200">Your words: {covered} of {totalWords}</span>
        <strong className="text-amber-200 text-lg">{percent}%</strong>
      </div>
      <div role="progressbar" aria-label="Your words completed" aria-valuenow={percent}
        aria-valuetext={`${covered} of ${totalWords} words · ${percent}%`}
        className="w-full bg-zinc-800 rounded-full h-2">
        <div className="bg-amber-500 h-2 rounded-full transition-all duration-300"
          style={{ width: `${percent}%` }} />
      </div>
    </div>
  );

  // Overall accuracy across all user lines
  const overallAccuracy = useMemo(() => {
    if (lineResults.length === 0) return 0;
    const total = lineResults.reduce((sum, r) => sum + r.accuracy, 0);
    return Math.round(total / lineResults.length);
  }, [lineResults]);

  // Get display name for a role

  // Start the rehearsal — begin advancing through sections.
  // IMPORTANT: warmAudioContext() MUST be called here, in the synchronous
  // call stack of the user's click event. The browser only allows
  // AudioContext.resume() during a user gesture. If we wait until
  // advanceInternal fires (from a useEffect), the browser silently blocks
  // the resume and gavel knocks never play. This was the root cause of
  // "gavel sounds never audible" — the context was created outside a
  // gesture and stayed permanently suspended.
  const startRehearsal = useCallback((startIndex = 0) => {
    warmAudioContext();
    cancelledRef.current = false;
    // SAFETY-06: reset step ceiling + re-read env override on explicit start.
    stepCountRef.current = 0;
    maxSessionStepsRef.current = resolveMaxSessionSteps();
    sessionStartRef.current = new Date().toISOString();
    sessionIdRef.current = crypto.randomUUID();
    setRevealed(false); setPrefix(""); setChunk(null); setChunkPreview(false);
    setCurrentIndex(startIndex);
    setLineResults([]);
    setCredited(new Set());
    setCompletedLines(new Set());
    setRehearsalState("ready");
    stopSpeaking();
    const gen = ++advanceGenRef.current;
    void advanceInternalRef.current?.(startIndex, gen);
  }, []);

  const [lineMode, setLineMode] = useState<"build" | "whole">("build");
  const beginTurn = useCallback((gen: number) => {
    if (lineMode !== "whole") {
      setBuilding(true);
      setChunk(0);
      setChunkPreview(true);
      setRehearsalState("checking");
      return;
    }
    setRehearsalState("listening");
    setTimeout(() => {
      if (!cancelledRef.current && gen === advanceGenRef.current) startListeningRef.current();
    }, 400);
  }, [lineMode, setBuilding, setChunk, setChunkPreview, setRehearsalState]);

  // Internal advance — walks through lines with a generation guard.
  // Only the matching generation is allowed to continue; a new call
  // to advanceToLine() bumps the generation so any old chain exits.
  const advanceInternal = useCallback(async (index: number, gen: number) => {
    if (cancelledRef.current || index >= sections.length) {
      setRehearsalState("complete");
      return;
    }

    // SAFETY-06 session step ceiling gate.
    stepCountRef.current += 1;
    if (checkStepCeiling(stepCountRef.current, maxSessionStepsRef.current) === "halt") {
      console.warn(
        `[SAFETY-06] Session step ceiling (${maxSessionStepsRef.current}) reached — halting auto-advance`,
      );
      cancelledRef.current = true;
      setRehearsalState("complete");
      return;
    }

    const stale = () => cancelledRef.current || gen !== advanceGenRef.current;

    setRevealed(false); setPrefix(""); setChunk(null); setChunkPreview(false);
    setCurrentIndex(index);
    setTranscript("");
    setCurrentComparison(null);
    setSttError(null);

    const section = sections[index];

    // Check for gavel marks and play knock sounds (use MRAM field first)
    const gavelCount = section.gavels > 0 ? section.gavels : countGavelMarks(section.text);
    if (gavelCount > 0 && !stale()) {
      await playGavelKnocks(gavelCount);
    }

    if (stale()) return;

    const action = decideLineAction(section, selectedRole);

    if (action === "user-turn") {
      beginTurn(gen);
      return;
    } else if (action === "ai-speaks" && section.speaker) {
      // AI reads this line
      setRehearsalState("ai-speaking");

      const cleanText = cleanRitualText(section.text);
      if (cleanText) {
        let spoken = false;
        for (let attempt = 0; attempt < 2 && !spoken; attempt++) {
          if (stale()) return;
          try {
            await speakAsRole(cleanText, section.speaker, voiceMapRef.current, section.style, section.audio);
            spoken = true;
            // Check if a fallback was used (primary engine failed but browser worked)
            const fallbackMsg = getLastTTSError();
            if (fallbackMsg) {
              setTtsToast(fallbackMsg + " — using browser voice as fallback");
              clearLastTTSError();
              setTimeout(() => setTtsToast(null), 5000);
            }
          } catch (err) {
            // Don't retry if this was an intentional abort
            if (err instanceof DOMException && err.name === "AbortError") return;
            console.warn(
              `TTS failed for line ${index} (${section.speaker}), attempt ${attempt + 1}:`,
              err
            );
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 1000));
            } else {
              await new Promise((r) => setTimeout(r, 1500));
            }
          }
        }
      }

      if (!stale()) {
        // Small gap between lines to avoid hammering the TTS API
        await new Promise((r) => setTimeout(r, 150));
        // Auto-advance to next line (same generation — not a new entry)
        advanceInternalRef.current?.(index + 1, gen);
      }
    } else {
      // silent-advance: stage direction, structural cue, or speaker-performed
      // action with no spoken text. Brief pause then skip to the next line so
      // the user isn't stuck waiting for a recitation that doesn't exist.
      await new Promise((r) => setTimeout(r, 150));
      if (!stale()) {
        advanceInternalRef.current?.(index + 1, gen);
      }
    }
  }, [sections, selectedRole, beginTurn]);

  useEffect(() => {
    advanceInternalRef.current = advanceInternal;
  }, [advanceInternal]);

  // Public entry point — bumps generation to cancel any running chain
  const advanceToLine = useCallback((index: number) => {
    stopSpeaking();
    const gen = ++advanceGenRef.current;
    advanceInternal(index, gen);
  }, [advanceInternal]);

  // Centralized comparison-result handler. Called from all 4 places that
  // compute a ComparisonResult: stopListening (browser STT branch), the
  // transcribing useEffect (Whisper path), the auto-checking useEffect
  // (browser STT auto-stop), and handleCheckTyped (typed input).
  //
  // Routes to one of two states:
  //   - accuracy >= AUTO_ADVANCE_THRESHOLD → "auto-advancing" (brief checkmark,
  //     then advance to next line after AUTO_ADVANCE_BEAT_MS)
  //   - otherwise → "checking" (judging screen with diff and retry)
  //
  // The auto-advance setTimeout uses the existing generation-counter cancel
  // pattern from advanceInternal (line 198): capture advanceGenRef at submit
  // time, check it inside the callback, and no-op if the generation has been
  // bumped (meaning external navigation like jumpToLine, Back, Next, or
  // restartRehearsal fired during the beat).
  const submitComparisonResult = useCallback(
    (spoken: string) => {
      const combined = `${prefix} ${spoken}`.trim();
      const result = compareTexts(combined, target);
      if (currentSection?.speaker === selectedRole && result.correctWords) {
        const offset = !firstPart ? 0 : wordCount(chunks.slice(0, firstPart).join(" "));
        setCredited(previous => {
          const next = new Set(previous);
          let position = offset;
          for (const diff of result.diffs) {
            if (diff.type === "extra") continue;
            if (diff.type === "correct" || diff.type === "phonetic_match" || diff.type === "fuzzy_match") {
              next.add(`${currentIndex}:${position}`);
            }
            position++;
          }
          return next;
        });
      }
      setTranscript(combined);
      setCurrentComparison(result);
      if (chunk !== null && chunk + 1 < stepCount) {
        // A successful recall opens the next study card, not a new recording.
        if (result.accuracy >= DEFAULT_AUTO_ADVANCE_THRESHOLD && !resumePoint(combined, result)) {
          sttAttemptRef.current++;
          setCurrentComparison(null);
          setTranscript("");
          setPrefix("");
          setChunk(chunk + 1);
          setChunkPreview(true);
        }
        setRehearsalState("checking");
        return;
      }

      // Only a full recitation counts in history, not the last isolated sentence.
      if (target === fullLine) {
        setLineResults((prev) => [
          ...prev,
          { sectionIndex: currentIndex, accuracy: result.accuracy, comparison: result },
        ]);
      }

      const action = planComparisonAction(
        result.accuracy,
        currentIndex,
        DEFAULT_AUTO_ADVANCE_THRESHOLD,
        DEFAULT_AUTO_ADVANCE_BEAT_MS,
      );

      if (action.kind === "auto-advance" && !resumePoint(combined, result)) {
        if (target === fullLine && currentSection?.speaker === selectedRole) {
          setCompletedLines(previous => new Set(previous).add(currentIndex));
          setPassed(previous => new Set(previous).add(indices?.[currentIndex] ?? currentIndex));
        }
        setRehearsalState("auto-advancing");
        const gen = advanceGenRef.current;
        setTimeout(() => {
          if (cancelledRef.current) return;
          if (gen !== advanceGenRef.current) return;
          advanceToLine(action.nextIndex);
        }, action.beatMs);
      } else {
        setRehearsalState("checking");
      }
    },
    [currentIndex, advanceToLine, prefix, target, chunk, stepCount, fullLine, currentSection, selectedRole, firstPart, chunks, indices],
  );

  // Start listening (voice input) — uses either Web Speech or Whisper engine
  const startListening = useCallback(() => {
    const provider = sttProviderRef.current;

    if (provider === "browser" && !isWebSpeechAvailable()) {
      setCurrentComparison(null);
      setRehearsalState("checking");
      setSttError("Speech recognition not available. Use Chrome, Edge, or Safari.");
      return;
    }
    if (provider !== "browser" && !isMediaRecorderAvailable()) {
      setSttError("MediaRecorder not available in this browser.");
      return;
    }

    setCaptionFailed(false);
    setSttError(null);
    setTranscript("");
    transcriptRef.current = "";

    try {
      const engine = provider !== "browser"
        ? createWhisperEngine()
        : createWebSpeechEngine();

      engineRef.current = engine;
      const attempt = ++sttAttemptRef.current;
      const isStaleAttempt = () => cancelledRef.current || attempt !== sttAttemptRef.current;

      engine.onResult = (result) => {
        if (isStaleAttempt()) return;
        transcriptRef.current = result.transcript;
        setTranscript(result.transcript);
        if (provider !== "browser" && result.isFinal && result.transcript.trim() && currentSection) {
          stopCaptions();
          engineRef.current = null;
          submitComparisonResult(result.transcript);

          // The final result owns completion; a provider onEnd after it must
          // not score the same attempt a second time.
          sttAttemptRef.current += 1;
        }
      };

      engine.onError = (error, wait) => {
        if (isStaleAttempt()) return;
        stopCaptions();
        setRetrySeconds(wait);
        setSttError(error);
        setRehearsalState("user-turn");
      };

      engine.onEnd = () => {
        if (isStaleAttempt()) return;
        stopCaptions();
        engineRef.current = null;
        if (transcriptRef.current.trim() && currentSection) {
          submitComparisonResult(transcriptRef.current);

        } else {
          // Whisper empty completions must reach the explicit retry/type/
          // skip UI rather than silently starting another recording.
          setCurrentComparison(null);
          setRehearsalState(provider !== "browser" ? "checking" : "user-turn");
        }
      };

      engine.onSilence = () => {
        if (isStaleAttempt()) return;
        stopListeningRef.current();
      };

      engine.start();
      markLine(currentIndex);
      if (provider === "hybrid") {
        // Display only. Whisper owns silence detection, transcriptRef and scoring.
        try {
          const captions = createWebSpeechEngine();
          captionRef.current = captions;
          const active = () => !isStaleAttempt() && captionRef.current === captions;
          captions.onResult = result => {
            if (active()) setTranscript(result.transcript);
          };
          captions.onError = captions.onEnd = () => {
            if (active()) setCaptionFailed(true);
          };
          captions.start();
          if (!captions.isListening()) setCaptionFailed(true);
        } catch {
          setCaptionFailed(true);
        }
      }
      setRehearsalState("listening");
    } catch (err) {
      setSttError(err instanceof Error ? err.message : "Failed to start speech recognition");
    }
  }, [currentSection, submitComparisonResult, stopCaptions, currentIndex, markLine]);

  // Keep ref in sync so advanceToLine can call it without circular deps
  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  // Stop listening and check accuracy
  const stopListening = useCallback(() => {
    const provider = sttProviderRef.current;

    if (provider !== "browser") {
      // MediaRecorder implementations may invoke onstop synchronously.
      // Set the intermediate state before stop() so onEnd owns the result.
      setRehearsalState("transcribing");
    }

    if (engineRef.current) {
      stopCaptions();
      engineRef.current.stop();
    }

    if (provider !== "browser") {
      // Whisper: recording stopped, now waiting for server transcription.
      // The engine's onResult callback will fire once the transcript arrives.
      // We show a "transcribing" spinner in the meantime.
      // The completion callback owns the final state.
    } else {
      // Silence can arrive before React renders the latest recognition result.
      engineRef.current = null;
      const captured = transcriptRef.current;
      if (captured.trim() && currentSection) {
        // Ignore the subsequent recognition.onend for this scored attempt.
        sttAttemptRef.current += 1;
        submitComparisonResult(captured);


      } else {
        setRehearsalState("checking");
      }
    }
  }, [currentSection, submitComparisonResult, stopCaptions]);

  useEffect(() => {
    stopListeningRef.current = stopListening;
  }, [stopListening]);

  // Check typed input
  const handleCheckTyped = useCallback(() => {
    if (transcript && currentSection) {
      submitComparisonResult(transcript);


    }
  }, [transcript, currentSection, submitComparisonResult]);

  // Continue to next line after checking
  const continueAfterCheck = useCallback(() => {
    stopSpeaking();
    advanceToLine(currentIndex + 1);
  }, [advanceToLine, currentIndex]);

  function prepareAttempt(index: number | null, kept = "") {
    stopSpeaking();
    sttAttemptRef.current++;
    if (currentComparison && target === fullLine) setLineResults(prev => prev.slice(0, -1));
    setCurrentComparison(null);
    setTranscript("");
    setRevealed(false);
    setPrefix(kept);
    setChunk(index);
  }

  function retry(index: number | null, kept = "") {
    markLine(currentIndex);
    prepareAttempt(index, kept);
    setChunkPreview(false);
    if (inputMode === "type") {
      setRehearsalState("user-turn");
      return;
    }
    setRehearsalState("listening");
    const gen = ++advanceGenRef.current;
    setTimeout(() => {
      if (!cancelledRef.current && gen === advanceGenRef.current) startListeningRef.current();
    }, 400);
  }

  function reviewChunk(index: number) {
    prepareAttempt(index);
    setChunkPreview(true);
    setRehearsalState("checking");
  }

  const primary = "px-4 py-3 rounded-lg font-semibold bg-amber-500 text-zinc-950 hover:bg-amber-400";
  const secondary = "px-4 py-3 rounded-lg font-medium bg-zinc-700 text-zinc-100 hover:bg-zinc-600";
  const chunkEntry = chunks.length > 1 && (<>
    <button className={secondary} onClick={() => { setBuilding(false); reviewChunk(0); }}>Practice in chunks</button>
    <button className={secondary} onClick={() => { setBuilding(true); reviewChunk(0); }}>Build up the line</button>
  </>);
  const chunkControls = chunk !== null && (
    <div className="drill-nav flex flex-wrap justify-center gap-1.5">
      {chunk > 0 && <button aria-label="Previous chunk" className={secondary} onClick={() => reviewChunk(chunk - 1)}>‹ Prev</button>}
      {chunk + 1 < stepCount && <button aria-label="Next chunk" className={secondary} onClick={() => reviewChunk(chunk + 1)}>Next ›</button>}
      {!building && !entireLine && chunks.length > 1 && <button className={secondary} onClick={() => retry(null)}>Retry whole line</button>}
      <button className={secondary} onClick={continueAfterCheck}>{building ? "Next line" : "Continue"}</button>
    </div>
  );

  // Skip user's line (they can't remember)
  const skipLine = useCallback(() => {
    if (currentSection) {
      setLineResults((prev) => [
        ...prev,
        {
          sectionIndex: currentIndex,
          accuracy: 0,
          comparison: {
            diffs: [],
            accuracy: 0,
            totalWords: 0,
            correctWords: 0,
            phoneticMatches: 0,
            fuzzyMatches: 0,
            wrongWords: 0,
            missingWords: currentSection.text.split(/\s+/).length,
            extraWords: 0,
            troubleSpots: [],
          },
        },
      ]);
    }
    advanceToLine(currentIndex + 1);
  }, [advanceToLine, currentIndex, currentSection]);

  // Stop/cancel the entire rehearsal
  const stopRehearsal = useCallback(() => {
    cancelledRef.current = true;
    sttAttemptRef.current += 1;
    stopSpeaking();
    if (engineRef.current) {
      stopCaptions();
      engineRef.current.stop();
      engineRef.current = null;
    }
    releaseSpeechResources();
    setRehearsalState("setup");
    setRevealed(false); setPrefix(""); setChunk(null); setChunkPreview(false);
    setCurrentIndex(0);
    setTranscript("");
    setCurrentComparison(null);
    setLineResults([]);
    setCredited(new Set());
    setCompletedLines(new Set());
    setSttError(null);
  }, [stopCaptions]);

  // Restart rehearsal
  const restartRehearsal = useCallback(() => {
    setLineResults([]);
    setCredited(new Set());
    setCompletedLines(new Set());
    setCurrentComparison(null);
    setTranscript("");
    startRehearsal();
  }, [startRehearsal]);

  // Jump to any line — speaks the clicked line first, then continues rehearsal.
  const jumpToLine = useCallback(
    async (index: number) => {
      if (index < 0 || index >= sections.length) return;

      markLine(index);
      // Stop everything in-flight
      const gen = ++advanceGenRef.current;
      cancelledRef.current = false;
      stepCountRef.current = 0; // SAFETY-06: reset on explicit Next/Back/line-click
      stopSpeaking();
      sttAttemptRef.current += 1;
      if (engineRef.current) {
        stopCaptions();
        engineRef.current.stop();
        engineRef.current = null;
      }
      setTranscript("");
      setCurrentComparison(null);
      setSttError(null);
    setRevealed(false); setPrefix(""); setChunk(null); setChunkPreview(false);
      setCurrentIndex(index);

      const section = sections[index];
      const stale = () => cancelledRef.current || gen !== advanceGenRef.current;

      // Play gavel knocks if present
      const gavelCount = section.gavels > 0 ? section.gavels : countGavelMarks(section.text);
      if (gavelCount > 0 && !stale()) {
        await playGavelKnocks(gavelCount);
      }
      if (stale()) return;

      // Route the clicked line the same way natural advance does, so that
      // clicking the user's own role lands on a listening turn instead of
      // the AI reading it aloud.
      const action = decideLineAction(section, selectedRole);

      if (action === "user-turn") {
        beginTurn(gen);
        return;
      }

      if (action === "ai-speaks" && section.speaker) {
        const cleanText = cleanRitualText(section.text);
        if (cleanText) {
          setRehearsalState("ai-speaking");
          try {
            await speakAsRole(cleanText, section.speaker, voiceMapRef.current, section.style, section.audio);
          } catch {
            /* ignore */
          }
        }
      }

      if (stale()) return;

      // Silent-advance or AI-speaks: continue rehearsal from the next line.
      advanceToLine(index + 1);
    },
    [stopCaptions, sections, advanceToLine, selectedRole, beginTurn, markLine],
  );

  // Click-to-speak: tap the current line's text to re-hear it (one-shot).
  // Non-current lines are handled by jumpToLine on the outer div.
  const handleCurrentLineSpeak = useCallback(
    async (index: number, e: React.MouseEvent) => {
      e.stopPropagation();
      const section = sections[index];
      if (!section) return;

      // Kill any running advanceInternal chain (bumps generation + stops audio)
      ++advanceGenRef.current;
      cancelledRef.current = true;
      stopSpeaking();

      // Clear the "AI speaking" overlay so it doesn't stick
      if (rehearsalState === "ai-speaking") {
        setRehearsalState("user-turn");
      }

      const cleanText = cleanRitualText(section.text);
      if (!cleanText) return;

      if (section.speaker) {
        try {
          await speakAsRole(cleanText, section.speaker, voiceMapRef.current, section.style, section.audio);
        } catch {
          try { await speak(cleanText); } catch { /* ignore */ }
        }
      } else {
        try { await speak(cleanText); } catch { /* ignore */ }
      }
    },
    [rehearsalState, sections],
  );

  // Upsert one encrypted session as lines pass, even if practice ends early.

  useEffect(() => {
    const checkpoint = rehearsalState === "auto-advancing" && completedLines.has(currentIndex);
    if ((!checkpoint && rehearsalState !== "complete") || lineResults.length === 0) return;
    if (!documentId) return;

    const degree = sections[0]?.degree || "Unknown";
    const duration = Math.round(
      (Date.now() - new Date(sessionStartRef.current).getTime()) / 1000
    );

    // Collect all trouble spots across lines
    const allTroubleSpots = new Map<string, number>();
    for (const r of lineResults) {
      for (const word of r.comparison.troubleSpots) {
        allTroubleSpots.set(word, (allTroubleSpots.get(word) || 0) + 1);
      }
    }
    const topTroubleSpots = [...allTroubleSpots.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([w]) => w);

    const sessionId = sessionIdRef.current;
    const session: PracticeSession = {
      id: sessionId,
      documentId,
      documentTitle: documentTitle || "Unknown",
      mode: solo ? "solo" : "rehearsal",
      role: selectedRole,
      degree,
      sectionName: null,
      overallAccuracy,
      linesAttempted: lineResults.length,
      linesNailed: lineResults.filter((r) => r.accuracy >= 90).length,
      troubleSpots: topTroubleSpots,
      startedAt: sessionStartRef.current,
      duration,
    };

    const lineScores: LineScore[] = lineResults.map((r, i) => ({
      id: `${sessionId}-line-${i}`,
      sessionId,
      sectionName: sections[r.sectionIndex]?.sectionName || "Unknown",
      lineIndex: indices?.[r.sectionIndex] ?? r.sectionIndex,
      accuracy: r.accuracy,
      completed: completedLines.has(r.sectionIndex) && r.accuracy >= DEFAULT_AUTO_ADVANCE_THRESHOLD,
      wrongWords: r.comparison.wrongWords,
      missingWords: r.comparison.missingWords,
      troubleSpots: r.comparison.troubleSpots,
      timestamp: new Date().toISOString(),
    }));

    saveSession(session, lineScores).then(() => setSaveError(false), () => setSaveError(true));
  }, [rehearsalState, completedLines, currentIndex, lineResults, documentId, documentTitle, sections, selectedRole, overallAccuracy, solo, indices]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      if (engineRef.current) {
        stopCaptions();
        engineRef.current.stop();
      }
      stopSpeaking();
      releaseSpeechResources();
      void allowScreenSleep();
    };
  }, [stopCaptions]);

  // Keep the screen awake while the rehearsal is live. Covers every
  // active state (AI speaking, user's turn, listening, checking, etc.)
  // but lets the screen sleep during setup and after completion.
  useEffect(() => {
    const active = rehearsalState !== "setup"
      && rehearsalState !== "ready"
      && rehearsalState !== "complete";
    if (active) {
      void keepScreenAwake();
    } else {
      void allowScreenSleep();
      // Rehearsal is no longer running — release the cached mic stream so
      // the orange "in-use" indicator on iOS goes away. Re-acquired on the
      // first line of the next rehearsal.
      releaseSpeechResources();
    }
  }, [rehearsalState]);

  // Only prefetch during full rehearsal. Solo never needs other voices. Fires
  // 2.5s after mount so it doesn't race with a user who immediately
  // starts rehearsing (which would otherwise double-POST the same
  // cache key). preloadGeminiRitual internally skips cache hits, so
  // repeat mounts and Listen/Rehearsal switches are cheap. Errors are
  // swallowed end-to-end.
  useEffect(() => {
    if (!preload || process.env.NEXT_PUBLIC_LOCAL_GEMINI === "1") return;
    let abortFn: (() => void) | null = null;
    let cancelled = false;

    const timeoutId = window.setTimeout(() => {
      if (cancelled) return;
      try {
        const gapLines = sections
          .filter((s) => s.speaker && s.speaker !== selectedRole && !s.audio && cleanRitualText(s.text).length > 0)
          .map((s) => ({
            text: cleanRitualText(s.text),
            role: s.speaker,
            style: s.style,
          }));
        if (gapLines.length === 0) return;
        const { abort } = preloadGeminiRitual(gapLines, undefined, 250);
        abortFn = abort;
      } catch (err) {
        console.warn("[tts-gap] silent preload setup failed", err);
      }
    }, 2500);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      if (abortFn) abortFn();
    };
  }, [sections, preload, selectedRole]);

  // ============================================================
  // RENDER
  // ============================================================

  // Setup: pick a role
  if (rehearsalState === "setup") {
    return (
      <div className="practice-mode space-y-6">
        <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-6">
          <h2 className="text-lg font-semibold text-zinc-200 mb-2">
            Choose Your Role
          </h2>
          <p className="text-sm text-zinc-500 mb-4 max-w-2xl">
            Choose a role, then rehearse with the other officers or practice just your passages.
          </p>

          {saveError && <p role="alert">Progress could not be saved on this device.</p>}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {availableRoles.map((role) => {
              let count = 0, done = 0;
              script.forEach((line, index) => {
                if (line.speaker !== role || !cleanRitualText(line.text)) return;
                count++;
                if (passed?.has(index)) done++;
              });
              const completion = done === count ? 100 : Math.min(99, Math.round(done * 100 / count));
              const Icon = getRoleIcon(role);
              return (
                <button
                  key={role}
                  onClick={() => { warmAudioContext(); setSelectedRole(role); }}
                  className={`
                    flex items-start gap-4 text-left px-5 py-5 rounded-xl border-2 transition-all relative overflow-hidden group
                    ${selectedRole === role
                      ? "border-amber-500 bg-amber-500/10 text-amber-200 shadow-[0_0_15px_rgba(245,158,11,0.15)]"
                      : "border-zinc-800 bg-zinc-900 hover:border-amber-600/50 hover:bg-zinc-800 text-zinc-300"
                    }
                  `}
                >
                  {/* Icon Area */}
                  <div className={`
                    p-3 rounded-lg flex-shrink-0 transition-colors
                    ${selectedRole === role ? "bg-amber-500" : "bg-zinc-800 group-hover:bg-amber-900/40 text-zinc-400 group-hover:text-amber-500"}
                  `}>
                    {Icon ? (
                      <Icon className={`w-8 h-8 ${selectedRole === role ? "text-zinc-900" : ""}`} />
                    ) : (
                      <div className="w-8 h-8 flex items-center justify-center font-serif text-xl opacity-50">
                        {role.charAt(0)}
                      </div>
                    )}
                  </div>

                  {/* Text Area */}
                  <div className="min-w-0 flex-1">
                    <span className="font-serif font-bold tracking-wider text-lg block">{getRoleDisplayName(role)}</span>
                    <span className="block text-sm text-zinc-400 mt-1 font-mono">
                      {role}
                    </span>
                    <span className="block text-sm mt-1 text-amber-200 tabular-nums">
                      {historyError ? "Saved progress unavailable" : !passed && documentId ? "Loading progress…" :
                        `${completion}% complete · ${done} of ${count} line${count === 1 ? "" : "s"}`}
                    </span>
                    <span aria-hidden="true" className="block rounded-full bg-slate-700 h-1.5 mt-2">
                      <span className="block rounded-full bg-amber-400 h-full" style={{width: `${completion}%`}} />
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {selectedRole && (
            <div className="mt-6 space-y-4">
              <div role="group" aria-label="Rehearsal format" className="flex flex-wrap gap-2">
                {[false, true].map(value => (
                  <button key={String(value)} type="button" aria-pressed={solo === value} onClick={() => setSolo(value)}
                    className={`rounded-lg px-4 py-2 font-semibold ${solo === value ? "bg-[#ebc589] text-zinc-950" : "bg-zinc-800 text-zinc-200"}`}>
                    {value ? "My lines only" : "Full rehearsal"}
                  </button>
                ))}
              </div>
              <p className="text-sm text-slate-300" aria-live="polite">
                {solo
                  ? "Other officers stay silent. Scroll and tap any of your lines during practice."
                  : "Listen to the other officers and recite your lines when it’s your turn."}
              </p>
              <fieldset>
                <legend className="mb-2 text-sm text-zinc-300">Practice style</legend>
                <div className="flex flex-wrap gap-2">
                  {([ ["build", "Build up the line"], ["whole", "Whole line"] ] as const).map(([mode, label]) => (
                    <button key={mode} type="button" aria-pressed={lineMode === mode} onClick={() => setLineMode(mode)}
                      className={`rounded-lg px-4 py-2 font-semibold ${lineMode === mode ? "bg-[#ebc589] text-zinc-950" : "bg-zinc-800 text-zinc-200"}`}>
                      {label}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-sm text-zinc-400">{lineMode === "build" ? "Study the cipher first, then recite from memory. Learn each new chunk, then recite it with the one before it. Finish with the entire line." : "Hands-free: the microphone starts automatically with the cipher visible."}</p>
              </fieldset>

              {/* STT engine selector */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-xs text-zinc-500 uppercase tracking-wide">Voice Engine:</span>
                <div className="flex flex-wrap rounded-lg border border-zinc-700 overflow-hidden">
                  <button
                    onClick={() => setSTTProvider("browser")}
                    className={`px-3 py-1.5 text-xs font-medium transition-colors ${sttProvider === "browser"
                      ? "bg-amber-600 text-white"
                      : "bg-zinc-800 text-zinc-400 hover:text-zinc-200"
                      }`}
                  >
                    Browser
                  </button>
                  <button
                    disabled={whisperUnavailable}
                    onClick={() => setSTTProvider("whisper")}
                    className={`px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${sttProvider === "whisper"
                      ? "bg-amber-600 text-white"
                      : "bg-zinc-800 text-zinc-400 hover:text-zinc-200"
                      }`}
                  >
                    Whisper (Groq)
                  </button>
                  <button type="button" disabled={whisperUnavailable} aria-pressed={sttProvider === "hybrid"}
                    onClick={() => setSTTProvider("hybrid")}
                    className={`px-3 py-1.5 text-xs font-medium ${sttProvider === "hybrid" ? "bg-amber-600 text-white" : "bg-zinc-800 text-zinc-200"}`}>
                    Hybrid
                  </button>
                </div>
                <span className="text-xs text-zinc-600 basis-full md:basis-auto">
                  {whisperUnavailable ? "Whisper is unavailable in this preview. Browser recognition may send audio to your browser’s speech service."
                    : sttProvider === "hybrid"
                    ? "Live captions may send audio to your browser’s speech service. Groq receives the recording for Whisper scoring. Charges may apply."
                    : sttProvider === "whisper"
                    ? "Whisper sends recordings to Groq for transcription. Usage charges may apply."
                    : "Browser recognition may send audio to your browser’s speech service."}
                </span>
              </div>

              <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
                {(marked >= 0 || done.size > 0) && resumeIndex >= 0 && (
                  <button type="button" onClick={() => startRehearsal(marked >= 0 ? marked : resumeIndex)}
                    className="min-h-11 rounded-lg bg-amber-200 px-6 py-3 font-semibold text-slate-950 hover:bg-amber-100">
                    Resume Practice
                  </button>
                )}
                <button
                  disabled={sections.length === 0}
                  onClick={() => startRehearsal()}
                  className="disabled:opacity-40 px-8 py-3 bg-amber-600 hover:bg-amber-500 text-white rounded-lg font-semibold transition-colors flex items-center gap-2"
                >
                  <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                  Start Rehearsal
                </button>
                {!solo && !isTTSAvailable() && (
                  <p className="text-xs text-red-400">
                    Text-to-speech is not available in this browser. AI lines will be shown but not spoken.
                  </p>
                )}
              </div>

            </div>
          )}
        </div>
      </div>
    );
  }

  // Completed rehearsal
  if (rehearsalState === "complete") {
    return (
      <div className="space-y-6">
        <div className="bg-zinc-900 rounded-xl border border-zinc-800 p-6">
          <h2 className="text-xl font-semibold text-zinc-200 mb-2">
            Rehearsal Complete
          </h2>
          <p className="text-zinc-400 mb-6">
            You practiced as <span className="text-amber-400 font-medium">{selectedRole}</span>{" "}
            ({getRoleDisplayName(selectedRole!)}).
          </p>

          {wordProgress}
          {/* Overall score */}
          <div className="grid grid-cols-3 gap-4 mb-6">
            <div className="bg-zinc-800 rounded-lg p-4 text-center">
              <p className={`text-3xl font-bold ${overallAccuracy >= 85 ? "text-green-400" :
                overallAccuracy >= 70 ? "text-amber-400" :
                  overallAccuracy >= 50 ? "text-orange-400" : "text-red-400"
                }`}>
                {overallAccuracy}%
              </p>
              <p className="text-xs text-zinc-500 mt-1">Overall Accuracy</p>
            </div>
            <div className="bg-zinc-800 rounded-lg p-4 text-center">
              <p className="text-3xl font-bold text-amber-400">{lineResults.length}</p>
              <p className="text-xs text-zinc-500 mt-1">Lines Practiced</p>
            </div>
            <div className="bg-zinc-800 rounded-lg p-4 text-center">
              <p className="text-3xl font-bold text-green-400">
                {lineResults.filter((r) => r.accuracy >= 90).length}
              </p>
              <p className="text-xs text-zinc-500 mt-1">Lines Nailed</p>
            </div>
          </div>

          {/* Per-line results */}
          {lineResults.length > 0 && (
            <div className="space-y-3 mb-6">
              <h3 className="text-sm font-medium text-zinc-400 uppercase tracking-wide">
                Line-by-line Results
              </h3>
              {lineResults.map((result, i) => {
                const section = sections[result.sectionIndex];
                return (
                  <div
                    key={i}
                    className="flex items-center gap-3 px-4 py-3 bg-zinc-800/50 rounded-lg"
                  >
                    <span className={`text-lg font-bold w-12 text-right ${result.accuracy >= 90 ? "text-green-400" :
                      result.accuracy >= 70 ? "text-amber-400" :
                        result.accuracy >= 50 ? "text-orange-400" : "text-red-400"
                      }`}>
                      {result.accuracy}%
                    </span>
                    <span className="text-zinc-500">|</span>
                    <span className="text-zinc-300 text-sm truncate flex-1 font-mono">
                      {(section?.cipherText || cleanRitualText(section?.text || "")).slice(0, 80)}...
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            <button
              onClick={restartRehearsal}
              className="px-6 py-3 bg-amber-600 hover:bg-amber-500 text-white rounded-lg font-medium transition-colors"
            >
              Rehearse Again
            </button>
            <button
              onClick={stopRehearsal}
              className="px-6 py-3 bg-zinc-700 hover:bg-zinc-600 text-zinc-200 rounded-lg font-medium transition-colors"
            >
              Change Role
            </button>
            <Link
              href="/progress"
              className="px-6 py-3 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-lg font-medium transition-colors flex items-center gap-2"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
              View Progress
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Active rehearsal (ai-speaking, user-turn, listening, transcribing, checking)
  return (
    <div className="practice-mode active-drill space-y-2">
      {/* TTS fallback toast */}
      {ttsToast && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl px-4 py-3 flex items-center justify-between">
          <p className="text-amber-400 text-xs">{ttsToast}</p>
          <button
            onClick={() => setTtsToast(null)}
            className="text-amber-500/50 hover:text-amber-400 ml-3"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}
      {/* Header bar */}
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-zinc-200">
            {solo ? "My lines only" : "Rehearsal"} — <span className="text-amber-400">{getRoleDisplayName(selectedRole || "")}</span>
          </h2>
          <p className="text-xs text-zinc-500">
            Line {currentIndex + 1} of {sections.length} &middot;{" "}
            {done.size} of {userLineCount} lines complete
          </p>
        </div>
        <button
          onClick={stopRehearsal}
          className="shrink-0 whitespace-nowrap min-h-11 px-4 py-2 bg-zinc-700 hover:bg-zinc-600 text-zinc-300 rounded-lg text-sm transition-colors"
        >
          Stop
        </button>
      </div>

      {wordProgress}

      {!recalling && currentSection?.speaker === selectedRole && codedCue(currentSection) && (
        <button type="button" onClick={() => setRevealed(value => !value)}
          className="min-h-11 rounded-lg bg-zinc-800 px-4 py-2 text-sm font-semibold text-amber-200 hover:bg-zinc-700">
          {revealed ? "Show cipher" : "Reveal words"}
        </button>
      )}
      {leadIn && (
        <div className="text-sm text-slate-300">
          <span className="text-[#ebc589]">Silent cue · {leadIn.speaker}: </span>
          <span>{codedCue(leadIn) || "No coded cue"}</span>
        </div>
      )}
      {/* Script view — simple scrollable list */}
      <div
        ref={scriptContainerRef}
        className="script-panel bg-zinc-900 rounded-xl border border-zinc-800 p-3 overflow-y-auto"
      >
        {sections.map((section, i) => {
          const isPast = i < currentIndex;
          const isCurrent = i === currentIndex;
          const isUserSection = section.speaker === selectedRole;
          const completed = isUserSection && done.has(i);
          const gavels = section.gavels > 0 ? section.gavels : countGavelMarks(section.text);
          const cleanText = cleanRitualText(section.text);
          const cue = isUserSection && !recalling ? codedCue(section) : null;
          let displayText = section.cipherText || cleanText;
          if (isUserSection) {
            if (recalling) displayText = "";
            else if (!cue || (isCurrent && revealed)) displayText = isCurrent ? target : cleanText;
            else if (isCurrent && chunk !== null && !entireLine) displayText = chunkCue(cue, chunks.slice(), part, together);
            else displayText = cue;
          }

          // Auto-advance visual: when the user just recited a line with
          // accuracy >= threshold, render a green highlight + checkmark for
          // the brief beat before advancing to the next line. This replaces
          // the amber "your turn" highlight for this specific transition.
          const isAutoAdvancing = isCurrent && rehearsalState === "auto-advancing";
          const isSpeaking = isCurrent && isRehearsalLineSpeaking(rehearsalState);

          return (
            <div
              key={section.id}
              id={`rehearsal-line-${i}`}
              data-completed={completed || undefined}
              aria-current={isCurrent ? "step" : undefined}
              data-in-progress={marked === i || undefined}
              onClick={() => isCurrent ? markLine(i) : jumpToLine(i)}
              className={`
                script-line flex gap-3 px-3 py-2 rounded-lg mb-1 transition-all
                ${!isCurrent ? "cursor-pointer hover:bg-white/5" : ""}
                ${isPast && !completed ? "opacity-30" : ""}
                ${isCurrent && !isAutoAdvancing ? "active-speaker" : ""}
                ${isSpeaking ? "now-speaking" : ""}
                ${isAutoAdvancing ? "bg-green-500/15 border border-green-500/40" : ""}
                ${isCurrent && !isAutoAdvancing && isUserSection ? "bg-amber-500/10 border border-amber-500/30" : ""}
                ${isCurrent && !isAutoAdvancing && !isUserSection ? "bg-blue-500/10 border border-blue-500/20" : ""}
                ${!isCurrent && !isPast && !completed ? "opacity-60" : ""}
              `}
            >
              <span
                className={`
                  text-xs font-mono font-bold w-28 flex-shrink-0 pt-0.5 text-right
                  ${isAutoAdvancing ? "text-green-400" : ""}
                  ${isCurrent && !isAutoAdvancing && isUserSection ? "text-amber-400" : ""}
                  ${isCurrent && !isAutoAdvancing && !isUserSection ? "text-blue-400" : ""}
                  ${!isCurrent ? "text-zinc-600" : ""}
                `}
              >
                {section.speaker ? (
                  <span className="flex flex-col items-end leading-tight">
                    <span className="speaker-name">{getRoleDisplayName(section.speaker)}</span>
                    <span className="speaker-abbrev">{section.speaker}</span>
                    {marked === i && <span className="block text-xs text-yellow-200">In progress</span>}
                    {completed && <span className="line-complete-label">✓ Complete</span>}
                  </span>
                ) : "---"}
              </span>
              <span
                className={`
                  text-sm flex-1
                  ${isAutoAdvancing ? "text-green-200" : ""}
                  ${isCurrent && !isAutoAdvancing && isUserSection ? "text-amber-200" : ""}
                  ${isCurrent && !isAutoAdvancing && !isUserSection ? "text-blue-200" : ""}
                  ${isPast ? "text-zinc-600" : "text-zinc-400"}
                `}
              >
                {gavels > 0 && (
                  <span className="inline-flex gap-0.5 mr-1.5 align-middle" title={`${gavels} gavel knock${gavels !== 1 ? "s" : ""}`}>
                    {Array.from({ length: gavels }).map((_, g) => (
                      <span key={g} className="inline-block w-2 h-2 rounded-full bg-yellow-600/70" />
                    ))}
                  </span>
                )}
                {isAutoAdvancing && (
                  <span
                    role="status"
                    aria-label="Line correct, advancing"
                    className="inline-flex items-center gap-1.5 font-semibold text-green-400 mr-2"
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  </span>
                )}
                {(indices?.[i] ?? i) === prayerIndex && (
                  <span className="block text-sm font-semibold">Initiation prayer</span>
                )}
                {isUserSection ? (
                  <span className={isCurrent ? "text-lg font-medium leading-relaxed" : ""}>
                    {isCurrent && recalling ? (
                      <span className="inline-flex flex-wrap items-center gap-3">
                        <span aria-hidden="true" className="select-none blur-sm opacity-60">•••• ••••• ••• ••••••</span>
                        <span className="text-sm text-amber-200">Cipher hidden</span>
                      </span>
                    ) : displayText || (!recalling ? "No coded words for this line — recite from memory." : "[ Your line — recite from memory ]")}
                  </span>
                ) : displayText ? (
                  <span
                    className={`inline rounded transition-colors ${isCurrent ? "cursor-pointer hover:bg-white/5" : ""}`}
                    onClick={isCurrent ? (e) => handleCurrentLineSpeak(i, e) : undefined}
                    title={isCurrent ? "Click to hear this line again" : undefined}
                  >
                    {displayText}
                  </span>
                ) : (
                  <span className="italic text-zinc-600">[stage direction]</span>
                )}
              </span>
            </div>
          );
        })}
      </div>

      {/* Active area */}
      <div className="bg-zinc-900 rounded-xl border border-zinc-800 drill-controls p-2 sm:p-3" role="group" aria-label="Practice controls">
        {/* AI speaking */}
        {rehearsalState === "ai-speaking" && currentSection && (
          <div className="text-center space-y-4">
            <div className="flex items-center justify-center gap-3 text-blue-400">
              <div className="flex gap-1">
                <div className="w-1.5 h-6 bg-blue-500 rounded-full animate-bounce" style={{ animationDelay: "0ms" }} />
                <div className="w-1.5 h-8 bg-blue-500 rounded-full animate-bounce" style={{ animationDelay: "150ms" }} />
                <div className="w-1.5 h-5 bg-blue-500 rounded-full animate-bounce" style={{ animationDelay: "300ms" }} />
                <div className="w-1.5 h-7 bg-blue-500 rounded-full animate-bounce" style={{ animationDelay: "450ms" }} />
              </div>
              <span className="text-sm font-medium">
                {currentSection.speaker} ({getRoleDisplayName(currentSection.speaker!)}) is speaking...
              </span>
            </div>
            <p className="text-zinc-400 text-sm max-w-lg mx-auto font-mono">
              {currentSection.cipherText || cleanRitualText(currentSection.text)}
            </p>

            {/* Navigation buttons */}
            <div className="flex justify-center items-center gap-3">
              <button
                onClick={() => jumpToLine(currentIndex - 1)}
                disabled={currentIndex === 0}
                className="px-4 py-2 bg-zinc-700 hover:bg-zinc-600 disabled:opacity-30 disabled:cursor-not-allowed text-zinc-200 rounded-lg text-sm font-medium transition-colors flex items-center gap-1"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                </svg>
                Back
              </button>
              <button
                onClick={() => jumpToLine(currentIndex + 1)}
                disabled={currentIndex >= sections.length - 1}
                className="px-4 py-2 bg-zinc-700 hover:bg-zinc-600 disabled:opacity-30 disabled:cursor-not-allowed text-zinc-200 rounded-lg text-sm font-medium transition-colors flex items-center gap-1"
              >
                Next
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                </svg>
              </button>
            </div>
          </div>
        )}

        {/* User's turn — waiting to start (auto-listens in voice mode) */}
        {rehearsalState === "user-turn" && currentSection && (
          <div className="space-y-4">
            <div className="text-center">
              <span className="inline-block px-3 py-1 bg-amber-500/20 text-amber-400 rounded-full text-sm font-semibold mb-3">
                YOUR TURN — {selectedRole}
              </span>
              <p className="text-zinc-400 text-sm">
                {inputMode === "voice"
                  ? "Mic activating — recite your line..."
                  : "Recite your line. You can speak or type."}
              </p>
            </div>

            <div className="flex justify-center gap-3">
              {inputMode !== "voice" && (
                <button
                  onClick={() => {
                    setInputMode("voice");
                    startListening();
                  }}
                  className="px-6 py-3 bg-amber-600 hover:bg-amber-500 text-white rounded-lg font-medium transition-colors flex items-center gap-2"
                >
                  <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
                    <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
                  </svg>
                  Speak
                </button>
              )}
              <button
                onClick={() => {
                  setInputMode("type");
                  setTranscript("");
                }}
                className="px-6 py-3 bg-zinc-700 hover:bg-zinc-600 text-zinc-200 rounded-lg font-medium transition-colors"
              >
                Type
              </button>
              <button
                onClick={skipLine}
                className="px-6 py-3 bg-zinc-800 hover:bg-zinc-700 text-zinc-400 rounded-lg font-medium transition-colors text-sm"
              >
                Skip
              </button>
            </div>

            {/* Type input area */}
            {inputMode === "type" && rehearsalState === "user-turn" && (
              <div>
                <textarea
                  value={transcript}
                  onChange={(e) => setTranscript(e.target.value)}
                  placeholder={!recalling ? "Type your line..." : "Type your line from memory..."}
                  className="w-full h-24 px-4 py-3 bg-zinc-800 border border-zinc-700 rounded-lg text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-amber-500 resize-none"
                  autoFocus
                />
                <button
                  onClick={handleCheckTyped}
                  disabled={!transcript.trim()}
                  className="mt-2 px-6 py-2 bg-amber-600 hover:bg-amber-500 disabled:bg-zinc-700 disabled:text-zinc-500 text-white rounded-lg font-medium transition-colors"
                >
                  Check My Line
                </button>
              </div>
            )}
          </div>
        )}

        {/* Listening */}
        {rehearsalState === "listening" && (
          <div className="space-y-1">
            <div className="flex items-center justify-center gap-3 text-amber-400">
              <div className="flex gap-1">
                <div className="w-1.5 h-6 bg-amber-500 rounded-full animate-bounce" style={{ animationDelay: "0ms" }} />
                <div className="w-1.5 h-8 bg-amber-500 rounded-full animate-bounce" style={{ animationDelay: "150ms" }} />
                <div className="w-1.5 h-5 bg-amber-500 rounded-full animate-bounce" style={{ animationDelay: "300ms" }} />
                <div className="w-1.5 h-7 bg-amber-500 rounded-full animate-bounce" style={{ animationDelay: "450ms" }} />
                <div className="w-1.5 h-4 bg-amber-500 rounded-full animate-bounce" style={{ animationDelay: "600ms" }} />
              </div>
              <span className="text-sm font-medium">
                Listening — speak your line...
              </span>
            </div>
            <p className="text-xs text-zinc-500 text-center">
              Auto-stops after silence
            </p>

            {sttProvider !== "whisper" ? (
              <div className="p-4 bg-zinc-800/50 rounded-lg border border-zinc-700">
                <p className="text-xs text-amber-200 mb-1">Live transcript</p>
                <p aria-label="Live transcript" className="text-lg leading-relaxed text-zinc-100 break-words">
                  {captionFailed ? "Live captions unavailable. Whisper is still recording." : transcript || "Waiting for speech…"}
                </p>
              </div>
            ) : <p className="text-center text-sm text-zinc-300">Whisper transcribes after you stop. Choose Browser for live words.</p>}

            <div className="flex flex-col items-center gap-2">
              <button
                onClick={stopListening}
                className="px-6 py-3 bg-red-600 hover:bg-red-500 text-white rounded-lg font-medium transition-colors flex items-center gap-2 animate-pulse"
              >
                <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                  <rect x="6" y="6" width="12" height="12" rx="2" />
                </svg>
                Done Speaking
              </button>
            </div>
          </div>
        )}

        {/* Transcribing — Whisper processing audio */}
        {rehearsalState === "transcribing" && (
          <div className="space-y-4">
            <div className="flex items-center justify-center gap-3 text-purple-400">
              <svg className="w-5 h-5 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              <span className="text-sm font-medium">
                Transcribing with Whisper...
              </span>
            </div>
            <p className="text-xs text-zinc-500 text-center">
              Sending audio to Groq for high-accuracy transcription
            </p>
          </div>
        )}

        {chunk !== null && <div className="flex flex-wrap justify-center gap-x-3 text-sm text-amber-200" aria-live="polite">
          <span>
          {entireLine ? `Step ${stepCount} of ${stepCount} · Entire line` : building ? `Step ${chunk + 1} of ${stepCount} · ${together ? `Chunks ${firstPart + 1}–${part + 1} together` : `Learn chunk ${part + 1}`}`
            : `Chunk ${chunk + 1} of ${chunks.length}`}
          </span>
          {chunkPreview && rehearsalState === "checking" && !currentComparison && <span className="text-zinc-300">{target.split(/\s+/).length} words</span>}
        </div>}
        {prefix && rehearsalState === "listening" && <p className="text-center">Continue after “{prefix.split(" ").slice(-4).join(" ")}”</p>}
        {rehearsalState === "checking" && currentSection && (
          <div className="space-y-4">
            {chunk !== null && !currentComparison && chunkPreview ? (
              <div className="text-center space-y-1.5">
                <div className="drill-actions flex justify-center gap-1.5">
                  <button className={primary} onClick={() => retry(chunk)}>{entireLine ? "Practice entire line" : together ? "Practice together" : "Practice this chunk"}</button>
                  {building && chunk === 0 && chunks.length > 1 && (
                    <button type="button" aria-label="Jump to entire line" className="min-h-11 rounded-lg border border-amber-300/50 px-4 py-2 font-semibold text-amber-200 hover:bg-amber-300/10"
                      onClick={() => reviewChunk(stepCount - 1)}>
                      Entire line
                    </button>
                  )}
                </div>
                {chunkControls}
              </div>
            ) : currentComparison ? (
              <>
                {chunk === null ? <DiffDisplay result={currentComparison} /> : (
                  <p className="text-center text-amber-200">{currentComparison.accuracy}% accurate</p>
                )}

                {/* Show reference text if they got it wrong */}
                {currentComparison.accuracy < 100 && (
                  <div className="p-3 bg-zinc-800/50 rounded-lg border border-zinc-700">
                    <p className="text-xs text-zinc-400 mb-1">{chunk === null || entireLine ? "Correct text:" : together ? "This step:" : "This chunk:"}</p>
                    <ReferenceFeedback text={target} result={currentComparison} />
                  </div>
                )}

                {resume && <p className="text-center text-amber-200">Resume at: {normalize(target).split(/\s+/).slice(resume.offset, resume.offset + 5).join(" ")}</p>}
                <div className="flex flex-wrap justify-center gap-2">
                  {resume && <button className={primary} onClick={() => retry(chunk, resume.prefix)}>Pick up where I stopped</button>}
                  {chunk === null ? (<>
                    <button className={secondary} onClick={() => retry(null)}>Retry whole line</button>
                    {chunkEntry}
                    <button className={secondary} onClick={continueAfterCheck}>Continue</button>
                  </>) : <button className={primary} onClick={() => retry(chunk)}>{entireLine ? "Retry whole line" : together ? "Repeat together" : "Repeat chunk"}</button>}
                </div>
                {chunk !== null && chunkControls}

              </>
            ) : (
              <div className="text-center">
                {limited ? (
                  <div className="mb-3 space-y-2 text-sm text-amber-100">
                    <p>{sttError === "rate_limited" ? "Whisper practice limit reached." : "Groq has temporarily limited Whisper."}
                      {retrySeconds ? <WhisperWait seconds={retrySeconds} /> : " Try again later."}
                    </p>
                    {isWebSpeechAvailable() && <>
                      <button type="button" className={primary} onClick={() => {
                        sttProviderRef.current = "browser";
                        setSTTProvider("browser");
                        startListening();
                      }}>Retry with Browser</button>
                      <p>Speak again to continue with Browser. Audio may go to your browser’s speech service.</p>
                    </>}
                  </div>
                ) : <p className="text-zinc-400 text-sm mb-4">
                  No recitation captured. Try again or skip this line.
                </p>}
                {chunk !== null && !sttError && <p className="text-lg leading-relaxed mb-4">{target}</p>}
                {chunk === null ? chunkEntry : chunkControls}
                <div className="mt-2 flex flex-wrap justify-center gap-1.5">
                  <button
                    onClick={startListening}
                    className="px-6 py-3 bg-amber-600 hover:bg-amber-500 text-white rounded-lg font-medium transition-colors"
                  >
                    Try Again
                  </button>
                  <button
                    onClick={() => {
                      setSttError(null);
                      setInputMode("type");
                      setTranscript("");
                      setRehearsalState("user-turn");
                    }}
                    className="px-6 py-3 bg-zinc-700 hover:bg-zinc-600 text-zinc-200 rounded-lg font-medium transition-colors"
                  >
                    Type Instead
                  </button>
                  {chunk === null && (
                    <button
                      onClick={continueAfterCheck}
                      className="px-6 py-3 bg-zinc-700 hover:bg-zinc-600 text-zinc-200 rounded-lg font-medium transition-colors"
                    >
                      Skip
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* STT error */}
        {sttError && !limited && (
          <div className="mt-4 p-3 bg-red-900/50 border border-red-700 rounded-lg text-red-300 text-sm">
            {sttError}
          </div>
        )}
      </div>
    </div>
  );
}
