/** MM-02 regression: Whisper must complete every recording attempt. */
// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../api-fetch", () => ({
  fetchApi: vi.fn(),
}));

import { fetchApi } from "../api-fetch";
import { createWhisperEngine } from "../speech-to-text";

class FakeTrack {
  stop = vi.fn();
}

class FakeStream {
  active = true;
  getTracks() { return [new FakeTrack()]; }
}

const recorderInstances: FakeMediaRecorder[] = [];

class FakeMediaRecorder {
  static isTypeSupported() { return true; }
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public stream: MediaStream, public options: MediaRecorderOptions) {
    recorderInstances.push(this);
  }
  start() { this.state = "recording"; }
  stop() { this.state = "inactive"; this.onstop?.(); }
  emitChunk(text = "audio") {
    this.ondataavailable?.({ data: new Blob([text], { type: "audio/webm" }) });
  }
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function installMediaMocks() {
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  Object.defineProperty(window, "MediaRecorder", { configurable: true, value: FakeMediaRecorder });
  vi.stubGlobal("AudioContext", class {
    state = "closed";
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() {
      return { fftSize: 512, getFloatTimeDomainData() {} };
    }
    close() { return Promise.resolve(); }
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => new FakeStream()) },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("createWhisperEngine MM-02 completion", () => {
  it("emits a final empty result when recording has no chunks", async () => {
    installMediaMocks();
    const engine = createWhisperEngine();
    const results: string[] = [];
    engine.onResult = (result) => results.push(result.transcript);
    engine.onEnd = vi.fn();

    await engine.start();
    engine.stop();
    await flush();

    expect(results).toEqual([""]);
    expect(engine.onEnd).toHaveBeenCalledTimes(1);
  });

  it("emits a final empty result when Whisper returns no transcript", async () => {
    installMediaMocks();
    vi.mocked(fetchApi).mockResolvedValue(new Response(JSON.stringify({ transcript: "" }), { status: 200 }));
    const engine = createWhisperEngine();
    const results: string[] = [];
    engine.onResult = (result) => results.push(result.transcript);
    engine.onEnd = vi.fn();

    await engine.start();
    const recorder = recorderInstances.at(-1)!;
    recorder!.emitChunk();
    engine.stop();
    await flush();

    expect(results).toEqual([""]);
    expect(engine.onEnd).toHaveBeenCalledTimes(1);
  });

  it("reports retry seconds on a 429 without grading", async () => {
    installMediaMocks();
    vi.mocked(fetchApi).mockResolvedValue(Response.json({error: "rate_limited"},
      {status: 429, headers: {"Retry-After": "95"}}));
    const engine = createWhisperEngine();
    engine.onError = vi.fn();
    engine.onEnd = vi.fn();
    engine.onResult = vi.fn();
    await engine.start();
    recorderInstances.at(-1)!.emitChunk();
    engine.stop();
    await flush();
    expect(engine.onError).toHaveBeenCalledWith("rate_limited", 95);
    expect(engine.onResult).not.toHaveBeenCalled();
    expect(engine.onEnd).toHaveBeenCalledOnce();
  });

  it("preserves a normal final transcript", async () => {
    installMediaMocks();
    vi.mocked(fetchApi).mockResolvedValue(new Response(JSON.stringify({ transcript: "The lodge is open" }), { status: 200 }));
    const engine = createWhisperEngine();
    const results: string[] = [];
    engine.onResult = (result) => results.push(result.transcript);
    engine.onEnd = vi.fn();

    await engine.start();
    const recorder = recorderInstances.at(-1)!;
    recorder!.emitChunk();
    engine.stop();
    await flush();

    expect(results).toEqual(["The lodge is open"]);
    expect(engine.onEnd).toHaveBeenCalledTimes(1);
  });
});
