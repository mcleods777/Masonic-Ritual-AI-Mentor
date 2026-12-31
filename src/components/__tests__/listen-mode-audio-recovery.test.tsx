/** Explicit recovery controls for ListenMode audio failures. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { RitualSectionWithCipher } from "@/lib/storage";

if (typeof Element !== "undefined") Element.prototype.scrollIntoView = vi.fn();

const speakAsRoleMock = vi.fn();
const stopSpeakingMock = vi.fn();

vi.mock("@/lib/text-to-speech", () => ({
  speakAsRole: (...args: unknown[]) => speakAsRoleMock(...args),
  assignVoicesToRoles: vi.fn(() => new Map()),
  stopSpeaking: () => stopSpeakingMock(),
  isTTSAvailable: vi.fn(() => true),
}));
vi.mock("@/lib/gavel-sound", () => ({
  playGavelKnocks: vi.fn(async () => {}),
  countGavelMarks: vi.fn(() => 0),
  warmAudioContext: vi.fn(),
}));
vi.mock("@/lib/tts-cloud", () => ({
  preloadGeminiRitual: vi.fn(() => ({ abort: vi.fn(), done: Promise.resolve() })),
}));
vi.mock("@/lib/screen-wake-lock", () => ({
  keepScreenAwake: vi.fn(),
  allowScreenSleep: vi.fn(),
}));

import ListenMode from "../ListenMode";

function section(id: string, text: string): RitualSectionWithCipher {
  return { id, ritualId: "r1", order: 0, type: "dialogue", degree: "", sectionName: "", textCipher: "", textIv: "", text, cipherText: text, speaker: "WM", gavels: 0, action: "", audioCipher: undefined, audioIv: undefined, audio: undefined } as unknown as RitualSectionWithCipher;
}

describe("ListenMode explicit audio failure recovery", () => {
  beforeEach(() => {
    vi.useRealTimers();
    speakAsRoleMock.mockReset();
    stopSpeakingMock.mockReset();
  });
  afterEach(() => cleanup());

  it("pauses on the failed line and exposes accessible Retry and Skip controls after retry failure", async () => {
    speakAsRoleMock.mockRejectedValue(new Error("audio unavailable"));
    render(<ListenMode sections={[section("s1", "Failed line"), section("s2", "Next line")]} />);

    fireEvent.click(screen.getByRole("button", { name: /play ceremony/i }));

    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Paused at line 1 of 2"), { timeout: 3000 });
    await waitFor(() => expect(screen.getByRole("button", { name: /^retry failed line$/i })).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByRole("button", { name: /^skip failed line$/i })).toBeTruthy();
    expect(screen.getByText("Failed line").closest("div")?.className).toContain("bg-amber-500/10");
    expect(speakAsRoleMock).toHaveBeenCalledTimes(2);
  });

  it("retries the same line successfully and then advances", async () => {
    speakAsRoleMock.mockRejectedValueOnce(new Error("temporary"));
    speakAsRoleMock.mockRejectedValueOnce(new Error("temporary"));
    speakAsRoleMock.mockResolvedValue(undefined);
    render(<ListenMode sections={[section("s1", "Failed line"), section("s2", "Next line")]} />);
    fireEvent.click(screen.getByRole("button", { name: /play ceremony/i }));

    await waitFor(() => expect(screen.getByRole("button", { name: /^retry failed line$/i })).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: /^retry failed line$/i }));

    await waitFor(() => expect(speakAsRoleMock).toHaveBeenCalledTimes(3));
    expect(speakAsRoleMock.mock.calls[2][0]).toBe("Failed line");
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Ceremony complete"));
  });

  it("skips only when the user explicitly chooses Skip", async () => {
    speakAsRoleMock.mockRejectedValue(new Error("permanent"));
    render(<ListenMode sections={[section("s1", "Failed line"), section("s2", "Next line")]} />);
    fireEvent.click(screen.getByRole("button", { name: /play ceremony/i }));

    await waitFor(() => expect(screen.getByRole("button", { name: /^skip failed line$/i })).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: /^skip failed line$/i }));

    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Line 2 of 2"));
  });

  it("disables ordinary Resume while a failed line awaits a decision", async () => {
    speakAsRoleMock.mockRejectedValue(new Error("permanent"));
    render(<ListenMode sections={[section("s1", "Failed line"), section("s2", "Next line")]} />);
    fireEvent.click(screen.getByRole("button", { name: /play ceremony/i }));
    await screen.findByRole("button", { name: /retry failed line/i }, { timeout: 3000 });
    expect((screen.getByRole("button", { name: /^resume$/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("dismisses old recovery when explicitly jumping to another line", async () => {
    speakAsRoleMock.mockRejectedValue(new Error("permanent"));
    render(<ListenMode sections={[section("s1", "Failed line"), section("s2", "Next line")]} />);
    fireEvent.click(screen.getByRole("button", { name: /play ceremony/i }));
    await screen.findByRole("button", { name: /retry failed line/i }, { timeout: 3000 });
    speakAsRoleMock.mockResolvedValue(undefined);
    fireEvent.click(screen.getByText("Next line"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Ceremony complete"));
  });

  it("identifies the last playback source without exposing text", async () => {
    speakAsRoleMock.mockImplementation(async (_text, _role, _map, _style, audio, report) => {
      report?.(audio ? "File audio" : "Browser fallback");
    });
    render(<ListenMode sections={[{ ...section("a", "Blue sky"), audio: "YQ==" }, section("b", "Green field")]} />);
    fireEvent.click(screen.getByText("Blue sky"));
    expect(await screen.findByText("Line 1 · File audio")).toBeTruthy();
    fireEvent.click(screen.getByText("Green field"));
    expect(await screen.findByText("Line 2 · Browser fallback")).toBeTruthy();
  });

  it("cancels the recovery wait when stopped", async () => {
    speakAsRoleMock.mockRejectedValue(new Error("permanent"));
    render(<ListenMode sections={[section("s1", "Failed line"), section("s2", "Next line")]} />);
    fireEvent.click(screen.getByRole("button", { name: /play ceremony/i }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^retry failed line$/i })).toBeTruthy(), { timeout: 3000 });

    fireEvent.click(screen.getByRole("button", { name: /^stop$/i }));
    expect(screen.queryByRole("button", { name: /^retry failed line$/i })).not.toBeTruthy();
    expect(screen.queryByRole("button", { name: /^skip failed line$/i })).not.toBeTruthy();
  });
});
