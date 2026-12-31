/**
 * Standard speech playback and Gemini audio caching.
 *
 * Each engine calls its corresponding Next.js API route (which holds
 * the secret API key) and plays back the returned audio via an
 * HTMLAudioElement.
 */

import { fetchApi } from "./api-fetch";

// ============================================================
// Shared audio player
// ============================================================

let currentAudio: HTMLAudioElement | null = null;
let currentResolve: (() => void) | null = null;
let currentAbort: AbortController | null = null;

// Monotonic token. stopCloudAudio() bumps it to invalidate anything
// currently in flight; every playAudioBlob() captures the latest token
// at entry and re-reads before calling audio.play(). If another caller
// has bumped it since, this playback is stale and never starts.
// Prevents the "two rapid taps both reach playAudioBlob, both start
// audio.play() before the pause() from the second call catches the
// first" race — which produces audible voice overlap on mobile.
let playToken = 0;

/** Get a new AbortSignal for a TTS fetch. Aborts any previous in-flight fetch. */
export function getTTSAbortSignal(): AbortSignal {
  if (currentAbort) currentAbort.abort();
  currentAbort = new AbortController();
  return currentAbort.signal;
}

/** Play an audio blob and resolve when it finishes. */
export function playAudioBlob(blob: Blob): Promise<void> {
  return new Promise((resolve, reject) => {
    stopCloudAudio();
    // After stopCloudAudio() (which bumped playToken to invalidate any
    // prior call), claim the next token for this call. Anyone who
    // bumps after this will be newer than us; we'll see it.
    const myToken = ++playToken;

    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    currentAudio = audio;
    currentResolve = resolve;

    audio.onended = () => {
      URL.revokeObjectURL(url);
      if (currentAudio === audio) {
        currentAudio = null;
        currentResolve = null;
      }
      resolve();
    };
    audio.onerror = () => {
      URL.revokeObjectURL(url);
      if (currentAudio === audio) {
        currentAudio = null;
        currentResolve = null;
      }
      reject(new Error("Cloud TTS audio playback failed"));
    };

    // Final stale check just before actually starting playback. If
    // another playAudioBlob() call bumped the token between our
    // `++playToken` above and here, we're about to play a line the
    // user already moved past — bail before the browser emits sound.
    if (myToken !== playToken) {
      URL.revokeObjectURL(url);
      if (currentAudio === audio) {
        currentAudio = null;
        currentResolve = null;
      }
      resolve();
      return;
    }

    audio.play().catch((err) => {
      URL.revokeObjectURL(url);
      if (currentAudio === audio) {
        currentAudio = null;
        currentResolve = null;
      }
      // Browser throws AbortError when we pause() a still-loading audio;
      // that's expected during rapid-tap interruption, not a real error.
      if (err instanceof DOMException && err.name === "AbortError") {
        resolve();
        return;
      }
      reject(err);
    });
  });
}

/** Stop whatever cloud audio is currently playing and abort in-flight fetches. */
export function stopCloudAudio(): void {
  // Bump the token FIRST so any playAudioBlob() that is past its
  // cache lookup but hasn't yet called audio.play() sees the bump
  // and bails before starting playback.
  playToken++;
  // Abort any in-flight TTS fetch so it doesn't start playback after we stop
  if (currentAbort) {
    currentAbort.abort();
    currentAbort = null;
  }
  if (currentAudio) {
    currentAudio.pause();
    currentAudio.src = "";
    currentAudio = null;
  }
  // Resolve the pending playAudioBlob promise so callers (e.g. the
  // playFrom loop) don't hang forever waiting for audio that was stopped.
  if (currentResolve) {
    currentResolve();
    currentResolve = null;
  }
}

/** Whether cloud audio is currently playing. */
export function isCloudAudioPlaying(): boolean {
  return currentAudio !== null && !currentAudio.paused;
}

// ============================================================
// Google Cloud Text-to-Speech
// ============================================================

interface GoogleVoiceProfile {
  name: string;
  pitch: number;
  rate: number;
}

/**
 * Google Cloud Neural2 voice mappings for Masonic officer roles.
 * Uses different voices + pitch offsets so each officer sounds distinct.
 */
const GOOGLE_ROLE_VOICES: Record<string, GoogleVoiceProfile> = {
  // Principal officers — deeper, more deliberate
  WM:       { name: "en-US-Neural2-D", pitch: -2.0, rate: 0.90 },
  "W.M.":   { name: "en-US-Neural2-D", pitch: -2.0, rate: 0.90 },
  "W. M.":  { name: "en-US-Neural2-D", pitch: -2.0, rate: 0.90 },
  SW:       { name: "en-US-Neural2-A", pitch: -1.0, rate: 0.93 },
  "S.W.":   { name: "en-US-Neural2-A", pitch: -1.0, rate: 0.93 },
  "S. W.":  { name: "en-US-Neural2-A", pitch: -1.0, rate: 0.93 },
  JW:       { name: "en-US-Neural2-J", pitch: 0.0,  rate: 0.93 },
  "J.W.":   { name: "en-US-Neural2-J", pitch: 0.0,  rate: 0.93 },
  "J. W.":  { name: "en-US-Neural2-J", pitch: 0.0,  rate: 0.93 },
  // Deacons — slightly brighter
  SD:       { name: "en-US-Neural2-I", pitch: 1.0,  rate: 0.97 },
  "S.D.":   { name: "en-US-Neural2-I", pitch: 1.0,  rate: 0.97 },
  "S. D.":  { name: "en-US-Neural2-I", pitch: 1.0,  rate: 0.97 },
  JD:       { name: "en-GB-Neural2-B", pitch: 0.0,  rate: 0.97 },
  "J.D.":   { name: "en-GB-Neural2-B", pitch: 0.0,  rate: 0.97 },
  "J. D.":  { name: "en-GB-Neural2-B", pitch: 0.0,  rate: 0.97 },
  "S(orJ)D":{ name: "en-US-Neural2-I", pitch: 0.5,  rate: 0.97 },
  "S/J D":  { name: "en-US-Neural2-I", pitch: 0.5,  rate: 0.97 },
  // Other officers
  "S/Sec":  { name: "en-US-Neural2-A", pitch: 0.0,  rate: 1.0 },
  Sec:      { name: "en-US-Neural2-A", pitch: 0.0,  rate: 1.0 },
  "Sec.":   { name: "en-US-Neural2-A", pitch: 0.0,  rate: 1.0 },
  S:        { name: "en-US-Neural2-A", pitch: 0.0,  rate: 1.0 },
  Tr:       { name: "en-US-Neural2-J", pitch: -1.0, rate: 0.95 },
  Treas:    { name: "en-US-Neural2-J", pitch: -1.0, rate: 0.95 },
  "Treas.": { name: "en-US-Neural2-J", pitch: -1.0, rate: 0.95 },
  Ch:       { name: "en-US-Neural2-D", pitch: -3.0, rate: 0.85 },
  Chap:     { name: "en-US-Neural2-D", pitch: -3.0, rate: 0.85 },
  "Chap.":  { name: "en-US-Neural2-D", pitch: -3.0, rate: 0.85 },
  Marshal:  { name: "en-US-Neural2-I", pitch: -1.0, rate: 0.95 },
  T:        { name: "en-GB-Neural2-B", pitch: 2.0,  rate: 1.0 },
  Tyler:    { name: "en-GB-Neural2-B", pitch: 2.0,  rate: 1.0 },
  Candidate:{ name: "en-US-Neural2-A", pitch: 1.0,  rate: 0.90 },
  ALL:      { name: "en-US-Neural2-D", pitch: -1.0, rate: 0.88 },
  All:      { name: "en-US-Neural2-D", pitch: -1.0, rate: 0.88 },
  BR:       { name: "en-US-Neural2-I", pitch: 0.0,  rate: 0.95 },
  Bro:      { name: "en-US-Neural2-I", pitch: 0.0,  rate: 0.95 },
  "Bro.":   { name: "en-US-Neural2-I", pitch: 0.0,  rate: 0.95 },
  "SW/WM":      { name: "en-US-Neural2-D", pitch: -1.5, rate: 0.90 },
  // Additional role aliases from ritual files
  Trs:          { name: "en-US-Neural2-J", pitch: -1.0, rate: 0.95 },
  "WM/Chaplain":{ name: "en-US-Neural2-D", pitch: -3.0, rate: 0.85 },
  Voucher:      { name: "en-US-Neural2-I", pitch: 0.0,  rate: 0.95 },
  Vchr:         { name: "en-US-Neural2-I", pitch: 0.0,  rate: 0.95 },
  Narrator:     { name: "en-US-Neural2-A", pitch: 0.0,  rate: 1.0 },
  PRAYER:       { name: "en-US-Neural2-D", pitch: -3.0, rate: 0.85 },
  Prayer:       { name: "en-US-Neural2-D", pitch: -3.0, rate: 0.85 },
};

const GOOGLE_DEFAULT_VOICE: GoogleVoiceProfile = {
  name: "en-US-Neural2-D",
  pitch: 0,
  rate: 1.0,
};

export function getGoogleVoiceForRole(role: string): GoogleVoiceProfile {
  return GOOGLE_ROLE_VOICES[role] || GOOGLE_DEFAULT_VOICE;
}

/** Speak text using Google Cloud TTS (with retry for transient errors). */
export async function speakGoogleCloud(
  text: string,
  voiceName?: string,
  pitch?: number,
  speakingRate?: number
): Promise<void> {
  const MAX_RETRIES = 2;
  const RETRY_DELAYS = [500, 1500]; // ms backoff between retries
  const signal = getTTSAbortSignal();

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    // Re-throw abort errors immediately — don't retry intentional cancellations
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");

    let resp: Response;
    try {
      resp = await fetchApi("/api/tts/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          voiceName: voiceName ?? GOOGLE_DEFAULT_VOICE.name,
          pitch: pitch ?? GOOGLE_DEFAULT_VOICE.pitch,
          speakingRate: speakingRate ?? GOOGLE_DEFAULT_VOICE.rate,
        }),
        signal,
      });
    } catch (fetchErr) {
      // Abort errors should not be retried
      if (fetchErr instanceof DOMException && fetchErr.name === "AbortError") {
        throw fetchErr;
      }
      // Network error — retry if we can
      if (attempt < MAX_RETRIES) {
        console.warn(
          `Google TTS network error, retrying in ${RETRY_DELAYS[attempt]}ms (attempt ${attempt + 1}/${MAX_RETRIES})...`
        );
        await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt]));
        continue;
      }
      throw fetchErr;
    }

    if (resp.ok) {
      await playAudioBlob(await resp.blob());
      return;
    }

    // Retry on transient errors (429 rate limit, 500/503 server errors)
    const isRetryable = resp.status === 429 || resp.status >= 500;
    if (isRetryable && attempt < MAX_RETRIES) {
      console.warn(
        `Google TTS returned ${resp.status}, retrying in ${RETRY_DELAYS[attempt]}ms (attempt ${attempt + 1}/${MAX_RETRIES})...`
      );
      await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt]));
      continue;
    }

    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error((err as { error?: string }).error || "Google Cloud TTS failed");
  }
}

/** Speak text as a Masonic officer role using Google Cloud TTS. */
export async function speakGoogleCloudAsRole(
  text: string,
  role: string
): Promise<void> {
  const profile = getGoogleVoiceForRole(role);
  return speakGoogleCloud(text, profile.name, profile.pitch, profile.rate);
}

// ============================================================
// Deepgram Aura-2
// ============================================================

/**
 * Deepgram Aura-2 voice model IDs for Masonic officer roles.
 * Uses distinct Aura-2 voices so each officer sounds different.
 */
const DEEPGRAM_ROLE_VOICES: Record<string, string> = {
  // Principal officers — deeper, authoritative
  WM:       "aura-2-zeus-en",     // Zeus — commanding, deep
  "W.M.":   "aura-2-zeus-en",
  "W. M.":  "aura-2-zeus-en",
  SW:       "aura-2-orion-en",    // Orion — clear, steady
  "S.W.":   "aura-2-orion-en",
  "S. W.":  "aura-2-orion-en",
  JW:       "aura-2-arcas-en",    // Arcas — measured
  "J.W.":   "aura-2-arcas-en",
  "J. W.":  "aura-2-arcas-en",
  // Deacons
  SD:       "aura-2-orpheus-en",  // Orpheus — warm
  "S.D.":   "aura-2-orpheus-en",
  "S. D.":  "aura-2-orpheus-en",
  JD:       "aura-2-apollo-en",  // Perseus — distinct
  "J.D.":   "aura-2-apollo-en",
  "J. D.":  "aura-2-apollo-en",
  "S(orJ)D":"aura-2-orpheus-en",
  "S/J D":  "aura-2-orpheus-en",
  // Other officers
  "S/Sec":  "aura-2-orion-en",
  Sec:      "aura-2-orion-en",
  "Sec.":   "aura-2-orion-en",
  S:        "aura-2-orion-en",
  Tr:       "aura-2-arcas-en",
  Treas:    "aura-2-arcas-en",
  "Treas.": "aura-2-arcas-en",
  Ch:       "aura-2-hermes-en",   // Helios — resonant
  Chap:     "aura-2-hermes-en",
  "Chap.":  "aura-2-hermes-en",
  Marshal:  "aura-2-orpheus-en",
  T:        "aura-2-atlas-en",    // Angus — distinctive accent
  Tyler:    "aura-2-atlas-en",
  Candidate:"aura-2-arcas-en",
  ALL:      "aura-2-zeus-en",
  All:      "aura-2-zeus-en",
  BR:       "aura-2-orpheus-en",
  Bro:      "aura-2-orpheus-en",
  "Bro.":   "aura-2-orpheus-en",
  "SW/WM":      "aura-2-zeus-en",
  // Additional role aliases from ritual files
  Trs:          "aura-2-arcas-en",
  "WM/Chaplain":"aura-2-hermes-en",
  Voucher:      "aura-2-orpheus-en",
  Vchr:         "aura-2-orpheus-en",
  Narrator:     "aura-2-orion-en",
  PRAYER:       "aura-2-hermes-en",
  Prayer:       "aura-2-hermes-en",
};

const DEEPGRAM_DEFAULT_VOICE = "aura-2-orion-en";

export function getDeepgramVoiceForRole(role: string): string {
  return DEEPGRAM_ROLE_VOICES[role] || DEEPGRAM_DEFAULT_VOICE;
}

/** Speak text using Deepgram Aura-2 (with retry for transient errors). */
export async function speakDeepgram(
  text: string,
  model?: string
): Promise<void> {
  const MAX_RETRIES = 3;
  const RETRY_DELAYS = [400, 1000, 2000];
  const signal = getTTSAbortSignal();

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    // Re-throw abort errors immediately — don't retry intentional cancellations
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");

    let resp: Response;
    try {
      resp = await fetchApi("/api/tts/deepgram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          model: model || DEEPGRAM_DEFAULT_VOICE,
        }),
        signal,
      });
    } catch (fetchErr) {
      // Abort errors should not be retried
      if (fetchErr instanceof DOMException && fetchErr.name === "AbortError") {
        throw fetchErr;
      }
      // Network error — retry if we can
      if (attempt < MAX_RETRIES) {
        console.warn(
          `Deepgram TTS network error, retrying in ${RETRY_DELAYS[attempt]}ms (attempt ${attempt + 1}/${MAX_RETRIES})...`
        );
        await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt]));
        continue;
      }
      throw fetchErr;
    }

    if (resp.ok) {
      await playAudioBlob(await resp.blob());
      return;
    }

    // Retry on transient errors (429 rate limit, 500/503 server errors)
    const isRetryable = resp.status === 429 || resp.status >= 500;
    if (isRetryable && attempt < MAX_RETRIES) {
      console.warn(
        `Deepgram TTS returned ${resp.status}, retrying in ${RETRY_DELAYS[attempt]}ms (attempt ${attempt + 1}/${MAX_RETRIES})...`
      );
      await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt]));
      continue;
    }

    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error((err as { error?: string }).error || "Deepgram TTS failed");
  }
}

/** Speak text as a Masonic officer role using Deepgram Aura-2. */
export async function speakDeepgramAsRole(
  text: string,
  role: string
): Promise<void> {
  return speakDeepgram(text, getDeepgramVoiceForRole(role));
}

// ============================================================
// Kokoro (self-hosted, free)
// ============================================================

/**
 * Kokoro voice IDs for Masonic officer roles.
 * Uses a mix of American and British voices for variety.
 */
const KOKORO_ROLE_VOICES: Record<string, { voice: string; speed: number }> = {
  // Principal officers — deeper, deliberate
  WM:       { voice: "bm_george",  speed: 0.90 },   // British male — authoritative
  "W.M.":   { voice: "bm_george",  speed: 0.90 },
  "W. M.":  { voice: "bm_george",  speed: 0.90 },
  SW:       { voice: "am_adam",    speed: 0.93 },   // American male — steady
  "S.W.":   { voice: "am_adam",    speed: 0.93 },
  "S. W.":  { voice: "am_adam",    speed: 0.93 },
  JW:       { voice: "am_michael", speed: 0.93 },   // American male — clear
  "J.W.":   { voice: "am_michael", speed: 0.93 },
  "J. W.":  { voice: "am_michael", speed: 0.93 },
  // Deacons
  SD:       { voice: "bm_daniel",  speed: 0.97 },   // British male — warm
  "S.D.":   { voice: "bm_daniel",  speed: 0.97 },
  "S. D.":  { voice: "bm_daniel",  speed: 0.97 },
  JD:       { voice: "bm_lewis",   speed: 0.97 },   // British male — distinct
  "J.D.":   { voice: "bm_lewis",   speed: 0.97 },
  "J. D.":  { voice: "bm_lewis",   speed: 0.97 },
  "S(orJ)D":{ voice: "bm_daniel",  speed: 0.97 },
  "S/J D":  { voice: "bm_daniel",  speed: 0.97 },
  // Other officers
  "S/Sec":  { voice: "am_adam",    speed: 1.0 },
  Sec:      { voice: "am_adam",    speed: 1.0 },
  "Sec.":   { voice: "am_adam",    speed: 1.0 },
  S:        { voice: "am_adam",    speed: 1.0 },
  Tr:       { voice: "am_michael", speed: 0.95 },
  Treas:    { voice: "am_michael", speed: 0.95 },
  "Treas.": { voice: "am_michael", speed: 0.95 },
  Ch:       { voice: "bm_george",  speed: 0.85 },   // Chaplain — slowest, deepest
  Chap:     { voice: "bm_george",  speed: 0.85 },
  "Chap.":  { voice: "bm_george",  speed: 0.85 },
  Marshal:  { voice: "bm_daniel",  speed: 0.95 },
  T:        { voice: "bm_lewis",   speed: 1.0 },
  Tyler:    { voice: "bm_lewis",   speed: 1.0 },
  Candidate:{ voice: "am_adam",    speed: 0.90 },
  ALL:      { voice: "bm_george",  speed: 0.88 },
  All:      { voice: "bm_george",  speed: 0.88 },
  BR:       { voice: "bm_daniel",  speed: 0.95 },
  Bro:      { voice: "bm_daniel",  speed: 0.95 },
  "Bro.":   { voice: "bm_daniel",  speed: 0.95 },
  "SW/WM":  { voice: "bm_george",  speed: 0.90 },
};

const KOKORO_DEFAULT_VOICE = { voice: "am_adam", speed: 1.0 };

export function getKokoroVoiceForRole(role: string): { voice: string; speed: number } {
  return KOKORO_ROLE_VOICES[role] || KOKORO_DEFAULT_VOICE;
}

/** Speak text using Kokoro TTS (with retry for transient errors). */
export async function speakKokoro(
  text: string,
  voice?: string,
  speed?: number
): Promise<void> {
  const MAX_RETRIES = 2;
  const RETRY_DELAYS = [500, 1500]; // ms backoff between retries
  const signal = getTTSAbortSignal();

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    // Re-throw abort errors immediately — don't retry intentional cancellations
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");

    let resp: Response;
    try {
      resp = await fetchApi("/api/tts/kokoro", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          voice: voice ?? KOKORO_DEFAULT_VOICE.voice,
          speed: speed ?? KOKORO_DEFAULT_VOICE.speed,
        }),
        signal,
      });
    } catch (fetchErr) {
      // Abort errors should not be retried
      if (fetchErr instanceof DOMException && fetchErr.name === "AbortError") {
        throw fetchErr;
      }
      // Network error — retry if we can
      if (attempt < MAX_RETRIES) {
        console.warn(
          `Kokoro TTS network error, retrying in ${RETRY_DELAYS[attempt]}ms (attempt ${attempt + 1}/${MAX_RETRIES})...`
        );
        await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt]));
        continue;
      }
      throw fetchErr;
    }

    if (resp.ok) {
      await playAudioBlob(await resp.blob());
      return;
    }

    // Retry on transient errors (429 rate limit, 500/503 server errors)
    const isRetryable = resp.status === 429 || resp.status >= 500;
    if (isRetryable && attempt < MAX_RETRIES) {
      console.warn(
        `Kokoro TTS returned ${resp.status}, retrying in ${RETRY_DELAYS[attempt]}ms (attempt ${attempt + 1}/${MAX_RETRIES})...`
      );
      await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt]));
      continue;
    }

    const err = await resp.json().catch(() => ({ error: resp.statusText }));
    throw new Error((err as { error?: string }).error || "Kokoro TTS failed");
  }
}

/** Speak text as a Masonic officer role using Kokoro TTS. */
export async function speakKokoroAsRole(
  text: string,
  role: string
): Promise<void> {
  const profile = getKokoroVoiceForRole(role);
  return speakKokoro(text, profile.voice, profile.speed);
}

const ROLE_GROUPS: string[][] = [
  // Group 0: Worshipful Master
  ["WM", "W.M.", "W. M.", "ALL", "All", "SW/WM", "WM/Chaplain"],
  // Group 1: Senior Warden
  ["SW", "S.W.", "S. W."],
  // Group 2: Junior Warden
  ["JW", "J.W.", "J. W."],
  // Group 3: Senior Deacon
  ["SD", "S.D.", "S. D.", "S(orJ)D", "S/J D"],
  // Group 4: Junior Deacon
  ["JD", "J.D.", "J. D."],
  // Group 5: Secretary
  ["S/Sec", "Sec", "Sec.", "S"],
  // Group 6: Chaplain / Prayer
  ["Ch", "Chap", "Chap.", "PRAYER", "Prayer"],
  // Group 7: Treasurer
  ["Tr", "Treas", "Treas.", "Trs"],
  // Group 8: Marshal / Tyler
  ["Marshal", "T", "Tyler"],
  // Group 9: Candidate / Brother
  ["Candidate", "C", "BR", "Bro", "Bro.", "Voucher", "Vchr"],
  // Group 10: Stewards
  ["Steward", "SS", "JS"],
  // Group 11: Narrator
  ["Narrator"],
];

/** Map a role to a group index (0-11). Returns -1 if not found. */
export function roleToGroup(role: string): number {
  for (let i = 0; i < ROLE_GROUPS.length; i++) {
    if (ROLE_GROUPS[i].includes(role)) return i;
  }
  return -1;
}

// ============================================================
// Gemini 3.1 Flash TTS
// ============================================================

import {
  getCachedAudio,
  putCachedAudio,
} from "./audio-cache";

/**
 * Default Masonic-role → Gemini-voice mapping. All male voices (Masonry
 * is a men's fraternity — female voices are never appropriate for these
 * roles). Concrete voice names from Google's published roster for
 * gemini-3.1-flash-tts-preview. Verified male via
 * https://docs.cloud.google.com/text-to-speech/docs/gemini-tts — prior
 * mapping accidentally used Kore, Zephyr, Aoede, Callirrhoe which are
 * all female voices. Fixed here.
 */
export const GEMINI_ROLE_VOICES: Record<string, string> = {
  WM: "Alnilam",         // firm and strong — authority of the Master
  SW: "Charon",          // calm and professional — principal officer
  JW: "Enceladus",       // deeper, weighted — the JW speaks with authority of station, not jovially
  SD: "Algenib",         // gravelly — carries orders about, masculine
  JD: "Orus",            // firm and decisive — gate-keeper role
  Sec: "Iapetus",        // clear and articulate — fits the record-keeper
  Trs: "Schedar",        // measured, steady — the treasurer's disposition
  Ch: "Achird",          // friendly and approachable — prayers land warm
  Marshal: "Fenrir",     // excitable and dynamic — the enforcer / Tyler
  Steward: "Rasalgethi", // distinctive male voice — attendant role
  Candidate: "Zubenelgenubi", // distinctive male — the new brother
  Narrator: "Enceladus", // breathy and soft — scene-setter voice
  // Catechism (explanatory lecture): instructor asking, candidate answering.
  // Without these, Q/A fall through roleToGroup → -1 → "Kore" (female) default,
  // producing a girl voice on explanatory bakes. Q reuses Achird (warm/pedagogical)
  // since that matches the voice-cast; A reuses Zubenelgenubi since A is the candidate.
  Q: "Achird",
  A: "Zubenelgenubi",
};

/**
 * Fallback voice for any path that can't find a mapped role (stale cache,
 * typo in a role map, explanatory-lecture speaker label without a male
 * mapping). Must be male — Masonry is a men's fraternity and female
 * voices in ritual/lecture audio are never appropriate.
 */
const GEMINI_MALE_FALLBACK_VOICE = "Enceladus";

/** Get the default Gemini voice for a Masonic role, or a male fallback. */
export function getGeminiVoiceForRole(role: string): string {
  // Try exact match first, then try group-based resolution for alias roles.
  if (GEMINI_ROLE_VOICES[role]) return GEMINI_ROLE_VOICES[role];
  const group = roleToGroup(role);
  if (group >= 0) {
    // Roles-to-group order must stay in sync with ROLE_GROUPS.
    // Mirror of GEMINI_ROLE_VOICES by group index. All male voices.
    // Groups 0-11 correspond to ROLE_GROUPS ordering.
    const groupDefaults = [
      "Alnilam", "Charon", "Enceladus", "Algenib", "Orus",
      "Iapetus", "Achird", "Schedar", "Fenrir",
      "Zubenelgenubi", "Rasalgethi", "Enceladus",
    ];
    return groupDefaults[group] ?? GEMINI_MALE_FALLBACK_VOICE;
  }
  return GEMINI_MALE_FALLBACK_VOICE;
}

/**
 * Content-addressed cache key for Gemini audio output.
 *
 * KEY_VERSION prefix lets us invalidate the cache when the server audio
 * format changes without clearing IndexedDB. Bump on any server-side
 * change that affects bytes (PCM → WAV wrapping, codec change, etc.).
 *
 *   v1: initial release — raw PCM bytes served as audio/mpeg (broken —
 *       browser played as garbled/robotic audio without WAV header)
 *   v2: server wraps PCM in 44-byte WAV/RIFF header → audio/wav
 *   v3: client patches the WAV header sizes to match the actual blob
 *       length (fixes ERR_REQUEST_RANGE_NOT_SATISFIABLE on Chromium when
 *       the streaming sentinel dataSize 0x7FFFFFFE was cached as-is and
 *       the audio element tried to range-fetch beyond the blob's true end)
 *   v4: server reverted from streamGenerateContent to batch generateContent
 *       — the streaming + chunked-transfer combo broke blob playback in
 *       Chromium even with patched WAV headers. v3 cache entries had
 *       client-patched headers but the batch flow produces different
 *       byte layouts, so invalidate.
 *   v5: preview TTS models 404 on batch generateContent — only the
 *       streamGenerateContent endpoint is exposed for them. Server now
 *       buffers the SSE stream into a complete WAV and returns it as a
 *       normal Content-Length response. Client gets a clean blob.
 */
async function geminiCacheKey(
  text: string,
  style: string | undefined,
  voice: string
): Promise<string> {
  const KEY_VERSION = "v5";
  const material = `${KEY_VERSION}\x00${text}\x00${style ?? ""}\x00${voice}`;
  const bytes = new TextEncoder().encode(material);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function base64ToBlob(b64: string, mimeType: string): Blob {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: mimeType });
}

/**
 * Server streams audio with a sentinel WAV dataSize (0x7FFFFFFE ~= 2 GB)
 * because the total length isn't known when the header is written. Once we
 * have the full blob client-side, rewrite the RIFF chunk size (offset 4)
 * and data chunk size (offset 40) to the real byte counts. Without this
 * fix, browsers parse the inflated dataSize, issue Range requests beyond
 * the actual blob length, and fail with ERR_REQUEST_RANGE_NOT_SATISFIABLE
 * — observed on Chromium playback of blob: URLs.
 *
 * Safe no-op for non-WAV blobs (other engines, unknown formats).
 */
async function patchStreamingWavSize(blob: Blob): Promise<Blob> {
  const buffer = await blob.arrayBuffer();
  const totalBytes = buffer.byteLength;
  if (totalBytes < 44) return blob;

  const view = new DataView(buffer);
  // 0x52494646 = "RIFF" (big-endian read of magic bytes)
  // 0x57415645 = "WAVE"
  if (view.getUint32(0, false) !== 0x52494646) return blob;
  if (view.getUint32(8, false) !== 0x57415645) return blob;

  const dataSize = totalBytes - 44;
  const patched = new ArrayBuffer(totalBytes);
  new Uint8Array(patched).set(new Uint8Array(buffer));
  const pView = new DataView(patched);
  pView.setUint32(4, totalBytes - 8, true);  // RIFF chunk size
  pView.setUint32(40, dataSize, true);       // data chunk size

  return new Blob([patched], { type: blob.type || "audio/wav" });
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/**
 * Speak text using Google Gemini 3.1 Flash TTS.
 *
 * Per eng-review decisions:
 *   - 1A: Client-side IndexedDB cache (getCachedAudio / putCachedAudio)
 *   - 3A: Server concatenates [style] text. Client sends separate params.
 */
export async function speakGemini(
  text: string,
  options: { style?: string; voice?: string; embeddedAudio?: string; role?: string; report?: (source: string) => void } = {}
): Promise<void> {
  const voice = options.voice ?? "Kore";

  // Embedded-audio short-circuit: if the .mram had audio baked in for
  // this line at build time (v3+ format), play those bytes directly.
  // Zero API call, zero network roundtrip, instant playback. The audio
  // was rendered with a specific (voice, style) combo at build time —
  // callers only pass embeddedAudio when that combo still matches what
  // we're speaking now (see speakGeminiAsRole voice-cast match check).
  if (options.embeddedAudio) {
    await playAudioBlob(base64ToBlob(options.embeddedAudio, "audio/ogg"));
    options.report?.("File audio");
    return;
  }

  const cacheKey = await geminiCacheKey(text, options.style, voice);

  // Cache hit: play from IndexedDB, no network call.
  const hit = await getCachedAudio(cacheKey);
  if (hit) {
    await playAudioBlob(base64ToBlob(hit.audioBase64, hit.mimeType));
    options.report?.("Cached Gemini");
    return;
  }

  const signal = getTTSAbortSignal();
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");

  // Observability: baked audio is missing AND cache is cold, so we're
  // about to hit the live /api/tts/gemini route. That's a bake gap.
  // Users won't see anything (playback still proceeds), but you'll see
  // these in devtools when debugging why a user had latency spikes.
  console.warn("[tts-gap]", {
    role: options.role ?? null,
    voice,
    style: options.style ?? null,
    textPreview: text.slice(0, 60),
    reason: "no-baked-audio",
  });

  // Retry transient failures (429 rate-limit, 5xx).
  const MAX_RETRIES = 2;
  const RETRY_DELAYS = [500, 1500];
  let resp: Response | null = null;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");

    try {
      resp = await fetchApi("/api/tts/gemini", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, style: options.style, voice }),
        signal,
      });
    } catch (fetchErr) {
      if (fetchErr instanceof DOMException && fetchErr.name === "AbortError") {
        throw fetchErr;
      }
      if (attempt < MAX_RETRIES) {
        console.warn(
          `Gemini TTS network error, retrying in ${RETRY_DELAYS[attempt]}ms (attempt ${attempt + 1}/${MAX_RETRIES})...`
        );
        await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt]));
        continue;
      }
      throw fetchErr;
    }

    if (resp.ok) break;

    const isRetryable = resp.status === 429 || resp.status >= 500;
    if (isRetryable && attempt < MAX_RETRIES) {
      console.warn(
        `Gemini TTS returned ${resp.status}, retrying in ${RETRY_DELAYS[attempt]}ms (attempt ${attempt + 1}/${MAX_RETRIES})...`
      );
      await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt]));
      continue;
    }

    const err = await resp.json().catch(() => ({ error: resp!.statusText }));
    throw new Error((err as { error?: string }).error || `Gemini TTS ${resp.status}`);
  }

  if (!resp || !resp.ok) {
    throw new Error("Gemini TTS failed after retries");
  }

  const rawBlob = await resp.blob();
  const blob = await patchStreamingWavSize(rawBlob);

  // Cache before playback so a re-request during the same rehearsal hits.
  // Fire-and-forget: the playback doesn't wait on the write.
  void (async () => {
    try {
      const audioBase64 = await blobToBase64(blob);
      await putCachedAudio({
        key: cacheKey,
        mimeType: blob.type || "audio/wav",
        audioBase64,
        createdAt: Date.now(),
      });
    } catch {
      // Silent — cache is optimization, audio already played.
    }
  })();

  await playAudioBlob(blob);
  options.report?.("Live Gemini");
}

/** Speak text as a Masonic officer role using Gemini TTS with optional style. */
export async function speakGeminiAsRole(
  text: string,
  role: string,
  style?: string,
  embeddedAudio?: string,
  report?: (source: string) => void,
): Promise<void> {
  return speakGemini(text, {
    report,
    voice: getGeminiVoiceForRole(role),
    style,
    embeddedAudio,
    role,
  });
}

/**
 * Prefetch and cache a single Gemini TTS rendering without playing it.
 * Cache hit: returns immediately. Cache miss: fetches, caches, returns.
 * Errors are swallowed — prefetch is best-effort; a failed prefetch just
 * means the user eats the cold-cache latency on that line.
 */
export async function prefetchGeminiLine(
  text: string,
  role: string,
  style?: string
): Promise<"hit" | "fetched" | "error"> {
  const voice = getGeminiVoiceForRole(role);
  const cacheKey = await geminiCacheKey(text, style, voice);

  const hit = await getCachedAudio(cacheKey);
  if (hit) return "hit";

  try {
    const resp = await fetchApi("/api/tts/gemini", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, style, voice }),
    });
    if (!resp.ok) return "error";
    const rawBlob = await resp.blob();
    const blob = await patchStreamingWavSize(rawBlob);
    const audioBase64 = await blobToBase64(blob);
    await putCachedAudio({
      key: cacheKey,
      mimeType: blob.type || "audio/wav",
      audioBase64,
      createdAt: Date.now(),
    });
    return "fetched";
  } catch {
    return "error";
  }
}

/**
 * Count how many spoken lines are already cached in IndexedDB. Lets the
 * preload panel show accurate state on mount (the cache is persistent
 * across React component lifecycles and mode switches, but the panel's
 * local useState is not). Skips lines without a speaker or empty text,
 * matching preloadGeminiRitual's own skip rules.
 */
export async function countCachedGeminiLines(
  lines: { text: string; role: string | null; style?: string }[]
): Promise<{ cached: number; total: number }> {
  let cached = 0;
  let total = 0;
  for (const line of lines) {
    if (!line.role || !line.text.trim()) continue;
    total++;
    const voice = getGeminiVoiceForRole(line.role);
    const key = await geminiCacheKey(line.text, line.style, voice);
    const hit = await getCachedAudio(key);
    if (hit) cached++;
  }
  return { cached, total };
}

/**
 * Progress callback for batch prefetch. Called after each line finishes.
 */
export interface PrefetchProgress {
  index: number;
  total: number;
  result: "hit" | "fetched" | "error" | "skipped";
  aborted?: boolean;
}

/**
 * Preload Gemini audio for an entire ritual. Iterates lines serially
 * with a small delay between fetches to respect the paid-tier rate
 * limits. Cache hits are free and fast; only uncached lines actually
 * hit the network.
 *
 * Returns a controller that callers can abort() to stop the preload
 * (e.g. when the user starts rehearsing before the preload finishes).
 */
export function preloadGeminiRitual(
  lines: { text: string; role: string | null; style?: string }[],
  onProgress?: (p: PrefetchProgress) => void,
  delayMs: number = 250
): { abort: () => void; done: Promise<void> } {
  let aborted = false;
  const abort = () => {
    aborted = true;
  };

  const done = (async () => {
    for (let i = 0; i < lines.length; i++) {
      if (aborted) {
        onProgress?.({ index: i, total: lines.length, result: "skipped", aborted: true });
        return;
      }
      const line = lines[i];
      if (!line.role || !line.text.trim()) {
        onProgress?.({ index: i, total: lines.length, result: "skipped" });
        continue;
      }
      const result = await prefetchGeminiLine(line.text, line.role, line.style);
      onProgress?.({ index: i, total: lines.length, result });
      if (result === "fetched" && i < lines.length - 1) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  })();

  return { abort, done };
}

// ============================================================
// Engine availability
// ============================================================

/** Check which cloud TTS engines are configured on the server. */
export async function fetchEngineAvailability(): Promise<{
  google: boolean;
  deepgram: boolean;
  kokoro: boolean;
  gemini: boolean;
}> {
  const empty = { google: false, deepgram: false, kokoro: false, gemini: false };
  try {
    const resp = await fetchApi("/api/tts/engines");
    if (!resp.ok) return empty;
    return resp.json();
  } catch {
    return empty;
  }
}
