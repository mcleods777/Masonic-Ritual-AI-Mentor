/** Whisper repair regressions must exercise the production component callbacks. */
// @vitest-environment jsdom

import { splitLine } from "@/lib/line-practice";
import { act, fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { onTestFinished, afterEach, describe, expect, it, vi } from "vitest";

const { engine } = vi.hoisted(() => ({
  engine: {
    start: vi.fn(),
    stop: vi.fn(),
    isListening: vi.fn(() => true),
    onResult: null as ((result: { transcript: string; isFinal: boolean; confidence: number }) => void) | null,
    onError: null as ((error: string, seconds?: number) => void) | null,
    onEnd: null as (() => void) | null,
    onSilence: null as (() => void) | null,
  },
}));

const { saveSession } = vi.hoisted(() => ({ saveSession: vi.fn(async () => {}) }));

vi.mock("@/lib/speech-to-text", () => ({
  createWhisperEngine: vi.fn(() => engine),
  createWebSpeechEngine: vi.fn(() => engine),
  isWebSpeechAvailable: vi.fn(() => true),
  isMediaRecorderAvailable: vi.fn(() => true),
  releaseSpeechResources: vi.fn(),
}));
vi.mock("@/lib/tts-cloud", () => ({ preloadGeminiRitual: vi.fn(() => ({ abort: vi.fn() })) }));
vi.mock("@/lib/text-to-speech", () => ({
  speak: vi.fn(async () => {}), speakAsRole: vi.fn(async () => {}),
  assignVoicesToRoles: vi.fn(() => new Map()), stopSpeaking: vi.fn(),
  isTTSAvailable: vi.fn(() => true), getLastTTSError: vi.fn(() => null), clearLastTTSError: vi.fn(),
}));
vi.mock("@/lib/gavel-sound", () => ({ playGavelKnocks: vi.fn(async () => {}), countGavelMarks: vi.fn(() => 0), warmAudioContext: vi.fn() }));
vi.mock("@/lib/screen-wake-lock", () => ({ keepScreenAwake: vi.fn(async () => {}), allowScreenSleep: vi.fn(async () => {}) }));
vi.mock("@/lib/performance-history", () => ({ saveSession }));
const history = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("@/lib/encrypted-history", () => ({ getEncryptedBundles: history }));

it("marks a whole-line attempt without granting completion", async () => {
  await startWhisper();
  expect(screen.getByText("In progress")).toBeTruthy();
  expect(screen.queryByText(/✓ Complete/)).toBeNull();
});

it("bookmarks a selected unfinished line across sessions and scopes without scoring it", async () => {
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {configurable: true, value: vi.fn()});
  onTestFinished(() => {
    if (scroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });
  const script = ["WM", "SW", "WM", "WM"].map((speaker, order) => ({
    ...sections[0], id: String(order), speaker, order, text: `Blue gate number ${order}.`,
  }));
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", {name}));
  const open = async () => {
    const view = render(<RehearsalMode sections={script} documentId="bookmark" />);
    click(/WM/);
    await screen.findByText(/0% complete · 0 of 3 lines/);
    return view;
  };
  const row = (i: number) => document.getElementById(`rehearsal-line-${i}`)!;
  const first = await open();
  click("My lines only"); click(/Start Rehearsal/);
  fireEvent.click(row(2));
  expect(row(2).textContent).toContain("In progress");
  first.unmount();
  const second = await open();
  click("Full rehearsal"); click("Resume Practice");
  expect(row(3).getAttribute("aria-current")).toBe("step");
  expect(row(3).dataset.inProgress).toBe("true");
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("0");
  expect(saveSession).not.toHaveBeenCalled();
  second.unmount();
  await open(); click(/Start Rehearsal/);
  expect(row(3).dataset.inProgress).toBe("true");
  fireEvent.click(row(3)); click("Practice this chunk");
  await waitFor(() => expect(engine.onResult).toBeTruthy());
  await act(async () => engine.onResult?.({transcript:script[3].text,isFinal:true,confidence:1}));
  expect(row(3).dataset.inProgress).toBeUndefined();
  expect(row(3).dataset.completed).toBe("true");
});

it.each(["Full rehearsal", "My lines only"])("resumes the first gap with saved word credit in %s", async mode => {
  const savedScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {configurable: true, value: vi.fn()});
  onTestFinished(() => {
    if (savedScroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", savedScroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });
  const script = ["WM", "SW", "WM", "WM"].map((speaker, order) => ({
    ...sections[0], id: String(order), speaker, order, text: `Blue gate number ${order}.`, cipherText: `B g n ${order}.`,
  }));
  history.mockResolvedValueOnce([{session:{documentId:"resume", role:"WM"},
    lineScores:[0, 3, 3].map(lineIndex => ({lineIndex, completed:true, accuracy:100}))}]);
  render(<RehearsalMode sections={script} documentId="resume" />);
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", {name}));
  click(/WM/); click(mode);
  fireEvent.click(await screen.findByRole("button", {name:"Resume Practice"}));
  const row = (i: number) => document.getElementById(`rehearsal-line-${i}`)!;
  const gap = mode === "Full rehearsal" ? 2 : 1;
  expect(row(gap).hasAttribute("aria-current")).toBe(true);
  expect(row(0).dataset.completed).toBe("true");
  expect(row(gap + 1).dataset.completed).toBe("true");
  expect(screen.getByText(/2 of 3 lines complete/)).toBeTruthy();
  const progress = () => screen.getByRole("progressbar").getAttribute("aria-valuenow");
  expect(progress()).toBe("66.7");
  fireEvent.click(row(0));
  click("Practice this chunk");
  await waitFor(() => expect(engine.onResult).toBeTruthy());
  await act(async () => engine.onResult?.({transcript:"Blue gate", isFinal:true, confidence:1}));
  expect(progress()).toBe("66.7");
  expect(row(0).dataset.completed).toBe("true");
});

it("shows distinct completed spoken lines per document and role after selection", async () => {
  const script = ["WM", "SW", "WM", "WM"].map((speaker, order) =>
    Object.assign({}, sections[0], {speaker, order, text: order === 3 ? "" : "Blue gate." }));
  const entry = (documentId:string, role:string, lineIndex:number, accuracy:number) => ({
    session: { documentId, role }, lineScores: [{lineIndex, accuracy}]
  });
  history.mockResolvedValueOnce([entry("a","WM",0,95),entry("a","WM",0,100),entry("b","WM",2,100),
    entry("a","WM",2,94),entry("a","SW",2,100),entry("a","WM",3,100)]);
  render(<RehearsalMode sections={script} documentId="a" />);
  fireEvent.click(screen.getByRole("button",{name:/WM/}));
  expect(await screen.findByText("50% complete · 1 of 2 lines")).toBeTruthy();
  expect(screen.getByText("0% complete · 0 of 1 line")).toBeTruthy();
});
vi.mock("next/link", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));

import RehearsalMode from "../RehearsalMode";
import { speakAsRole } from "@/lib/text-to-speech";

it("starts all my lines without a checklist and lets me jump with silent context and original scoring indexes", async ({onTestFinished}) => {
  onTestFinished(() => {
    if (scroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });
  // jsdom lacks this browser API when the active line changes.
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {configurable: true, value: vi.fn()});
  const script = [
    ["WM", "Short.", "Sh."], ["SW", "Next question.", "Nx q."],
    ["WM", "The garden gate is blue.", "Th gr gt is bl."], ["WM", "We are ready.", "W r rd."],
    ["SW", "Last question.", "Ls q."], ["WM", "End.", "En."],
  ].map(([speaker,text,cipherText], order) => ({id: String(order), degree: "QA", sectionName: "Sample", speaker, text, cipherText, order, gavels: 0, action: null}));
  render(<RehearsalMode sections={script as never[]} documentId="sample" />);
  fireEvent.click(screen.getByRole("button", {name:/WM/}));
  fireEvent.click(screen.getByRole("button", {name:"My lines only"}));
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByText(/Choose passages/)).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"Whole line"}));
  fireEvent.click(screen.getByRole("button", {name:/Start Rehearsal/}));
  await waitFor(() => expect(engine.start).toHaveBeenCalledOnce());
  expect(screen.getByText("Sh.")).toBeTruthy();
  expect(screen.getByText("W r rd.")).toBeTruthy();
  expect(screen.getByText("En.")).toBeTruthy();
  fireEvent.click(screen.getByText("Th gr gt is bl."));
  await screen.findByText("Nx q.");
  for (const count of [2,3,4]) {
    await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(count));
    await act(async () => engine.onResult?.({transcript:"Different words",isFinal:true,confidence:1}));
    fireEvent.click(screen.getByRole("button", {name:"Continue"}));
  }
  expect(speakAsRole).not.toHaveBeenCalled();
  await waitFor(() => expect(saveSession).toHaveBeenCalledWith(expect.objectContaining({mode:"solo",linesAttempted:3}),[2,3,5].map(lineIndex => expect.objectContaining({lineIndex}))));
});
import { createWebSpeechEngine, createWhisperEngine } from "@/lib/speech-to-text";

it("uses browser recognition in the local preview and scores after silence without Whisper", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubGlobal("location", new URL("http://localhost:3478/practice"));
  try {
    vi.mocked(createWebSpeechEngine).mockReturnValueOnce(engine);
    render(<RehearsalMode sections={sections} documentId="synthetic-doc" />);
    fireEvent.click(screen.getByRole("button", { name: /WM/ }));
    expect(screen.getByText(/Whisper is unavailable/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Whole line" }));
  fireEvent.click(screen.getByRole("button", { name: /Start Rehearsal/ }));
    await waitFor(() => expect(engine.onResult).toBeTruthy());
    await act(async () => {
      engine.onResult?.({ transcript: "A red circle.", isFinal: true, confidence: 1 });
      engine.onSilence?.();
    });
    expect(screen.getByRole("button", {name: "Continue"})).toBeTruthy();
    expect(createWhisperEngine).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
});

const sections = [{
  id: "s1", degree: "QA", sectionName: "QA", speaker: "WM", text: "A blue square.",
  cipherText: "", order: 0, gavels: 0, action: null,
}];

it.each(["Full rehearsal", "My lines only"])("offers the initiation prayer to WM in %s", async mode => {
  const prayer = Object.assign({}, sections[0], { speaker: mode === "Full rehearsal" ? "WM" : "Ch", degree: "Entered Apprentice",
    text: "Vouchsafe a sunny afternoon.", cipherText: "V a s a." });
  const script = [prayer, Object.assign({}, sections[0], {id:"next", order:1, degree:"Entered Apprentice"})];
  render(<RehearsalMode sections={script} documentTitle="Entered Apprentice - Initiation" />);
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", {name}));
  expect(screen.getByRole("button", {name:/WM/}).textContent).toContain("0 of 2 lines");
  click(/WM/); click(mode); click(/Start Rehearsal/);
  await screen.findByRole("button", {name:"Practice this chunk"});
  expect(screen.getByText("Initiation prayer")).toBeTruthy();
  expect(screen.getByText("V a s a.")).toBeTruthy();
  click("Reveal words");
  expect(screen.getByText(prayer.text)).toBeTruthy();
  expect(prayer.speaker).toBe(mode === "Full rehearsal" ? "WM" : "Ch");
});

it.each([["EA - Opening", "Vouchsafe a sunny afternoon."], ["EA - Initiation", "A different line."],
  ["Other - Initiation", "Vouchsafe a sunny afternoon."]])("keeps unrelated roles intact for %s", (title, text) => {
  const other = Object.assign({}, sections[0], {id:"other", order:1, speaker:"Ch", text});
  render(<RehearsalMode sections={[sections[0], other]} documentTitle={title} />);
  expect(screen.getByRole("button", {name:/WM/}).textContent).toContain("0 of 1 line");
  expect(screen.getByRole("button", {name:/Chaplain/})).toBeTruthy();
});

it("defaults to coded words and hides them without restarting the mic", async () => {
  await startWhisper("A bl sq.");
  expect(screen.queryByText("A blue square.")).toBeNull();
  expect(screen.getAllByText("A bl sq.").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button", {name: "Reveal words"}));
  expect(screen.queryByText("A bl sq.")).toBeNull();
  expect(screen.getByText("A blue square.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", {name: "Show cipher"}));
  expect(screen.getAllByText("A bl sq.").length).toBeGreaterThan(0);
  expect(engine.start).toHaveBeenCalledTimes(1);
});

it.each(["Full rehearsal", "My lines only"])("shows uncoded rows before recall in %s", async mode => {
  const script = [sections[0],
    { ...sections[0], id: "second", order: 1, text: "Green circle.", cipherText: "Green circle." },
    { ...sections[0], id: "third", order: 2, text: "Red star.", cipherText: "R st." }];
  render(<RehearsalMode sections={script} />);
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", {name}));
  click(/WM/); click(mode); click(/Start Rehearsal/);
  const practice = await screen.findByRole("button", {name: "Practice this chunk"});
  expect(screen.getByText("A blue square.")).toBeTruthy();
  expect(screen.getByText("Green circle.")).toBeTruthy();
  expect(screen.getByText("R st.")).toBeTruthy();
  expect(screen.queryByText("Red star.")).toBeNull();
  expect(screen.queryByText("Reveal words")).toBeNull();
  fireEvent.click(practice);
  expect(screen.queryByText("A blue square.")).toBeNull();
  expect(screen.queryByText("Green circle.")).toBeNull();
});

it("credits each correct word position once across repeated and combined chunks", async () => {
  const phrase = "Blue squares stand beside the tall orange gate.";
  const half = [phrase, phrase, phrase].join(" ");
  const text = `${half} ${half}`;
  const script = [Object.assign({}, sections[0], {text}), Object.assign({}, sections[0], {id:"other", order:1, speaker:"JD", text:"Look here."})];
  render(<RehearsalMode sections={script} documentId="word-progress" />);
  const click = (name:string|RegExp) => fireEvent.click(screen.getByRole("button", {name}));
  click(/WM/); click("My lines only"); click(/Start Rehearsal/);
  const progress = () => screen.getByRole("progressbar", {name:"Your words completed"}).getAttribute("aria-valuetext");
  await screen.findByText(/Step 1 of/);
  expect(progress()).toBe("0 of 48 words · 0%");
  const say = async (transcript:string) => act(async () => engine.onResult?.({transcript,isFinal:true,confidence:1}));
  click("Practice this chunk");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(1));
  await say("Blue squares stand beside the tall");
  expect(progress()).toBe("6 of 48 words · 12.5%");
  click("Repeat chunk");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(2));
  await say(phrase);
  expect(progress()).toBe("8 of 48 words · 16.7%");
  click("Practice this chunk");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(3));
  await say(phrase);
  expect(progress()).toBe("16 of 48 words · 33.3%");
  click("Practice together");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(4));
  await say(`${phrase} ${phrase}`);
  expect(progress()).toBe("16 of 48 words · 33.3%");
});

it("marks substitutions and omissions only during review", async () => {
  await startWhisper();
  await act(async () => engine.onResult?.({transcript:"A red",isFinal:true,confidence:1}));
  const review=screen.getByText("Correct text:").parentElement!;
  expect(review.querySelector('mark[data-error="wrong"]')?.textContent).toBe("blue");
  expect(review.querySelector('mark[data-error="missing"]')?.textContent).toBe("square");
  expect(review.textContent).toContain("A blue square.");
  for (const mark of review.querySelectorAll("mark")) {
    expect(mark.classList.contains("bg-transparent")).toBe(true);
    expect(mark.classList.contains("underline")).toBe(false);
  }
  fireEvent.click(screen.getByRole("button", {name:"Retry whole line"}));
  expect(screen.queryByText("Correct text:")).toBeNull();
});

it("checkpoints a full success before the role ends", async () => {
  const script = [sections[0], Object.assign({}, sections[0], {id:"next",order:1})];
  render(<RehearsalMode sections={script} documentId="midway" />);
  for (const name of [/WM/, /Whole line/, /Start Rehearsal/]) fireEvent.click(screen.getByRole("button",{name}));
  await waitFor(() => expect(engine.start).toHaveBeenCalled());
  await act(async () => engine.onResult?.({transcript:"A blue square",isFinal:true,confidence:1}));
  expect(saveSession).toHaveBeenCalledWith(expect.objectContaining({documentId:"midway"}),[expect.objectContaining({completed:true,lineIndex:0})]);
});

it("resumes after silence and records one combined line", async () => {
  await startWhisper();
  await act(async () => {
    engine.onSilence?.();
    engine.onResult?.({transcript:"A blue",isFinal:true,confidence:1});
  });
  fireEvent.click(screen.getByRole("button", {name:"Pick up where I stopped"}));
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(2));
  await act(async () => engine.onResult?.({transcript:"square",isFinal:true,confidence:1}));
  await waitFor(() => expect(saveSession).toHaveBeenCalledWith(expect.objectContaining({linesAttempted:1,overallAccuracy:100}),[expect.objectContaining({accuracy:100})]));
});

it("lets me repeat and move between chunks without scoring them as full lines", async () => {
  const text = "A blue square stands beside the green gate, A blue square stands beside the green gate, A blue square stands beside the green gate. A red circle sits beside the yellow door, A red circle sits beside the yellow door, A red circle sits beside the yellow door.";
  render(<RehearsalMode sections={sections.map(s => Object.assign({},s,{text}))} documentId="drill" />);
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", {name}));
  click(/WM/); click("Whole line"); click(/Start Rehearsal/);
  await waitFor(() => expect(engine.onResult).toBeTruthy());
  const say = async (transcript:string) => act(async () => engine.onResult?.({transcript,isFinal:true,confidence:1}));
  await say("A blue");
  click("Practice in chunks");
  expect(screen.getByText("Chunk 1 of 2")).toBeTruthy();
  click("Practice this chunk");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(2));
  await say("A blue square stands beside the green gate, A blue square stands beside the green gate, A blue square stands beside the green gate.");
  await screen.findByText("Chunk 2 of 2");
  expect(saveSession).not.toHaveBeenCalled();
  click("Retry whole line");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(3));
  await say(text);
  await waitFor(() => expect(saveSession).toHaveBeenCalledWith(expect.objectContaining({linesAttempted:1,overallAccuracy:100}), expect.anything()));
});

it("repeats the combined chunks from the beginning after an incomplete transition", async () => {
  const a = "A blue square stands beside the green gate, A blue square stands beside the green gate, A blue square stands beside the green gate.";
  const b = "A red circle sits beside the yellow door, A red circle sits beside the yellow door, A red circle sits beside the yellow door.";
  const c = "The old clock rings across the quiet street, The old clock rings across the quiet street, The old clock rings across the quiet street.";
  const text = [a,b,c].join(" ");
  render(<RehearsalMode sections={sections.map(s => Object.assign({}, s, {text}))} documentId="build" />);
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", {name}));
  click(/WM/); click("Whole line"); click(/Start Rehearsal/);
  await waitFor(() => expect(engine.onResult).toBeTruthy());
  const say = async (transcript:string) => act(async () => engine.onResult?.({transcript,isFinal:true,confidence:1}));
  await say("A blue");
  expect(screen.getByText("Retry whole line")).toBeTruthy();
  click("Build up the line");
  for (const part of [a,b,`${a} ${b}`,c,`${b} ${c}`,text]) {
    expect(screen.getByText(part)).toBeTruthy();
    expect(screen.queryByText("Retry whole line")).toBeNull();
    if (part !== text) click("Next chunk");
  }
  click("Previous chunk");
  click("Previous chunk");
  expect(screen.getByText(/Step 4 of 6/)).toBeTruthy();
  click("Previous chunk");
  click("Practice together");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(2));
  await say(a);
  expect(screen.queryByText("Pick up where I stopped")).toBeNull();
  expect(screen.queryByText(/Resume at:/)).toBeNull();
  expect(screen.queryByText("Retry whole line")).toBeNull();
  click("Repeat together");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(3));
  await say(`${a} ${b}`);
  await screen.findByText(/Step 4 of 6/);
  click("Next chunk");
  expect(screen.getByText(/Chunks 2–3 together/)).toBeTruthy();
  click("Practice together");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(4));
  await say(a);
  expect(screen.getByText("This step:").parentElement?.textContent).toContain(`${b} ${c}`);
  expect(screen.queryByText("Retry whole line")).toBeNull();
  click("Repeat together");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(5));
  await say(`${b} ${c}`);
  await screen.findByText(/Step 6 of 6 · Entire line/);
  expect(screen.getByText(text)).toBeTruthy();
  expect(saveSession).not.toHaveBeenCalled();
  click("Practice entire line");
  expect(screen.queryByText(text)).toBeNull();
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(6));
  await say(a);
  click("Retry whole line");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(7));
  await say(text);
  await waitFor(() => expect(saveSession).toHaveBeenCalledWith(expect.objectContaining({linesAttempted:1,overallAccuracy:100}), expect.anything()));
}, 15000);

it.each(["Full rehearsal", "My lines only"])("defaults to building long lines in %s", async (scope) => {
  const text = "A blue square stands beside the green gate, A blue square stands beside the green gate, A blue square stands beside the green gate. A red circle sits beside the yellow door, A red circle sits beside the yellow door, A red circle sits beside the yellow door.";
  render(<RehearsalMode sections={sections.map(s => Object.assign({}, s, {text}))} documentId="direct" />);
  const button = (name: string | RegExp) => screen.getByRole("button", {name});
  fireEvent.click(button(/WM/));
  expect(button("Build up the line").getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("group", {name:"Chunk size"})).toBeNull();
  fireEvent.click(button(scope));
  expect(screen.getByText(scope === "Full rehearsal" ? /Listen to the other officers/ : /Other officers stay silent/)).toBeTruthy();
  expect(screen.queryByRole("button", {name:"Practice in chunks"})).toBeNull();
  fireEvent.click(button(/Start Rehearsal/));
  await screen.findByText(/Step 1 of 3/);
  const controls = screen.getByRole("group", { name: "Practice controls" });
  expect(controls.contains(button("Practice this chunk"))).toBe(true);
  expect(controls.contains(button("Next chunk"))).toBe(true);
  expect(controls.contains(button("Next line"))).toBe(true);
  fireEvent.click(button("Jump to entire line"));
  expect(screen.getByText(/Step 3 of 3 · Entire line/)).toBeTruthy();
  expect(button("Practice entire line")).toBeTruthy();
  expect(screen.queryByText("Jump to entire line")).toBeNull();
  expect(engine.start).not.toHaveBeenCalled();
  fireEvent.click(button("Previous chunk"));
  fireEvent.click(button("Previous chunk"));
  expect(engine.start).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("A blue square stands");
  fireEvent.click(button("Practice this chunk"));
  expect(document.body.textContent).not.toContain("A blue square stands");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(1));
});

it("keeps ordinary lines whole and avoids tiny fragments", () => {
  const words = Array.from({length: 40}, (_, i) => `word${i}`).join(" ");
  expect(splitLine(words)).toEqual([words]);
  const long = `One two three four five. ${words} ${words}`;
  const parts = splitLine(long);
  expect(parts.join(" ")).toBe(long);
  expect(parts).toEqual(["One two three four five.", `${words} ${words}`]);
});

it("updates live captions only from browser speech, never the answer", async () => {
  render(<RehearsalMode sections={sections} documentId="live" />);
  for (const name of [/WM/, /Whole line/, /Browser/, /Start Rehearsal/]) {
    fireEvent.click(screen.getByRole("button", {name}));
  }
  await waitFor(() => expect(engine.start).toHaveBeenCalled());
  const captions = screen.getByLabelText("Live transcript");
  for (const transcript of ["A red", "A red triangle"]) {
    await act(async () => engine.onResult?.({transcript, isFinal:false, confidence:0.5}));
    expect(captions.textContent).toBe(transcript);
    expect(captions.textContent).not.toContain("blue square");
    expect(screen.getByText("A blue square.")).toBeTruthy();
  }
});

it.each([true, false])("Hybrid captions never score even if Whisper returns empty (result: %s)", async (success) => {
  const { createWebSpeechEngine } = await import("@/lib/speech-to-text");
  const browser = {...engine, start: vi.fn(), stop: vi.fn(), onSilence:null};
  vi.mocked(createWebSpeechEngine).mockReturnValueOnce(browser);
  render(<RehearsalMode sections={sections} documentId="hybrid" />);
  for (const name of [/WM/, /Whole line/, /Hybrid/, /Start Rehearsal/]) fireEvent.click(screen.getByRole("button", {name}));
  await waitFor(() => expect(browser.start).toHaveBeenCalledOnce());
  await act(async () => browser.onResult?.({transcript:"red circle",isFinal:true,confidence:1}));
  expect(screen.getByLabelText("Live transcript").textContent).toBe("red circle");
  expect(saveSession).not.toHaveBeenCalled();
  await act(async () => engine.onSilence?.());
  expect(browser.stop).toHaveBeenCalledOnce();
  await act(async () => {
    if (success) engine.onResult?.({transcript:"A blue square",isFinal:true,confidence:1});
    engine.onEnd?.();
  });
  if (success) await waitFor(() => expect(saveSession).toHaveBeenCalledWith(expect.objectContaining({overallAccuracy:100}),expect.anything()));
  else expect(screen.getByText(/No recitation captured/)).toBeTruthy();
});

it("focuses the coded cue on a short step and then combines it", async () => {
  const words = Array.from({length: 60}, (_,i) => `word${i}${i % 12 === 11 ? "." : ""}`);
  const codes = words.map((_,i) => `c${i}`);
  render(<RehearsalMode sections={sections.map(s => Object.assign({}, s, {text:words.join(" "), cipherText:codes.join(" ")}))} documentId="short" />);
  const click = (name:string|RegExp) => fireEvent.click(screen.getByRole("button", {name}));
  click(/WM/); click("Build up the line"); click(/Start Rehearsal/);
  await screen.findByText("12 words");
  expect(screen.getByText(codes.slice(0,12).join(" "))).toBeTruthy();
  click("Practice this chunk");
  expect(document.body.textContent).not.toContain("c11");
  await waitFor(() => expect(engine.start).toHaveBeenCalledOnce());
  await act(async () => engine.onResult?.({transcript:words.slice(0,12).join(" "),isFinal:true,confidence:1}));
  await screen.findByText(codes.slice(12,24).join(" "));
  expect(engine.start).toHaveBeenCalledOnce();
  click("Practice this chunk");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(2));
  await act(async () => engine.onResult?.({transcript:words.slice(12,24).join(" "),isFinal:true,confidence:1}));
  await screen.findByText(codes.slice(0,24).join(" "));
  expect(engine.start).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", {name: "Reveal words"}));
  expect(screen.getByText(words.slice(0,24).join(" "))).toBeTruthy();
  expect(document.body.textContent).not.toContain("word24");
  click("Practice together");
  expect(document.body.textContent).not.toContain("word12");
  expect(document.body.textContent).not.toContain("c12");
  expect(screen.getByText("Cipher hidden")).toBeTruthy();
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(3));
  await act(async () => engine.onResult?.({transcript:words.slice(0,24).join(" "),isFinal:true,confidence:1}));
  await screen.findByText(codes.slice(24,36).join(" "));
  click("Next chunk");
  expect(screen.getByText(codes.slice(12,36).join(" "))).toBeTruthy();
  click("Practice together");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(4));
  await act(async () => engine.onResult?.({transcript:words.slice(12,36).join(" "),isFinal:true,confidence:1}));
  await screen.findByText(codes.slice(36,48).join(" "));
  expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe("36 of 60 words · 60%");
  click("Next chunk");
  expect(screen.getByText(codes.slice(24,48).join(" "))).toBeTruthy();
});

it.each([true, false])("shows only the active sentence after a chunk timeout (speech: %s)", async (speech) => {
  const first = "The lantern shone across the river as the boat moved toward the distant wooden dock.";
  const middle = "A bright silver bell rang loudly in the center of the village before the rain began.";
  const last = "The orchard was quiet while the children waited for their friends beside the old stone wall.";
  const text = [first, middle, last].join(" ");
  render(<RehearsalMode sections={sections.map(s => Object.assign({}, s, {text}))} documentId="timeout" />);
  const click = (name:string|RegExp) => fireEvent.click(screen.getByRole("button", {name}));
  click(/WM/); click(/Start Rehearsal/);
  await screen.findByText(/Step 1 of 6/);
  click("Next chunk"); click("Practice this chunk");
  await waitFor(() => expect(engine.start).toHaveBeenCalledOnce());
  await act(async () => {
    engine.onSilence?.();
    if (speech) engine.onResult?.({transcript:"A bright silver bell orchard",isFinal:true,confidence:1});
    engine.onEnd?.();
  });
  expect(document.body.textContent).toContain(middle);
  if (speech) expect(screen.getByText("This chunk:").parentElement?.querySelector("mark")).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/lantern|orchard/i);
  expect(screen.queryByText("Pick up where I stopped")).toBeNull();
  expect(screen.queryByText(/Resume at:/)).toBeNull();
  expect(screen.queryByText("Retry whole line")).toBeNull();
  if (speech) click("Repeat chunk");
});

it.each(["Full rehearsal", "My lines only"])("%s previews every short reply and waits again after success", async (mode) => {
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {configurable:true, value:vi.fn()});
  onTestFinished(() => {
    if (scroll) Object.defineProperty(HTMLElement.prototype,"scrollIntoView",scroll);
    else Reflect.deleteProperty(HTMLElement.prototype,"scrollIntoView");
  });
  const script = ["Blue.", "Green."].map((text, order) => Object.assign({}, sections[0], {text, order, id:String(order), cipherText:order ? "Grn." : "Bl."}));
  render(<RehearsalMode sections={script} documentId="short-replies" />);
  const click = (name:string|RegExp) => fireEvent.click(screen.getByRole("button", {name}));
  click(/WM/); click(mode); click(/Start Rehearsal/);
  await screen.findByRole("button", {name:"Practice this chunk"});
  expect(engine.start).not.toHaveBeenCalled();
  click("Reveal words"); expect(screen.getByText("Blue.")).toBeTruthy();
  click("Practice this chunk");
  await waitFor(() => expect(engine.start).toHaveBeenCalledOnce());
  expect(document.body.textContent).not.toMatch(/Blue\.|Bl\./);
  await act(async () => engine.onResult?.({transcript:"Blue",isFinal:true,confidence:1}));
  await screen.findByRole("button", {name:"Practice this chunk"});
  expect(screen.getByText(/✓ Complete/).closest('.script-line')?.id).toBe('rehearsal-line-0');
  expect(document.getElementById('rehearsal-line-0')?.dataset.completed).toBe('true');
  expect(document.getElementById('rehearsal-line-1')?.dataset.completed).toBeUndefined();
  expect(engine.start).toHaveBeenCalledOnce();
  click("Reveal words"); expect(screen.getByText("Green.")).toBeTruthy();
  click("Practice this chunk");
  await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(2));
  await act(async () => engine.onResult?.({transcript:"Green",isFinal:true,confidence:1}));
  await waitFor(() => expect(saveSession).toHaveBeenCalledWith(expect.objectContaining({linesAttempted:2}),expect.anything()));
}, 12000);

async function startWhisper(cipher = "") {
  render(<RehearsalMode sections={sections.map(s => Object.assign({}, s, {cipherText: cipher}))} documentId="synthetic-doc" />);
  fireEvent.click(screen.getByRole("button", { name: /WM/ }));
  fireEvent.click(screen.getByRole("button", { name: "Whole line" }));
  fireEvent.click(screen.getByRole("button", { name: /Start Rehearsal/ }));
  await waitFor(() => expect(engine.onResult).toBeTruthy());
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  engine.onResult = null;
  engine.onError = null;
  engine.onEnd = null;
  engine.onSilence = null;
});

describe("RehearsalMode Whisper completion", () => {
  it("offers browser retry on the same turn after a Whisper limit", async () => {
    await startWhisper();
    fireEvent.click(screen.getByRole("button", {name: "Done Speaking"}));
    act(() => { engine.onError?.("rate_limited", 95); engine.onEnd?.(); });
    expect(screen.getByText(/1m 35s/)).toBeTruthy();
    expect(createWebSpeechEngine).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", {name: "Retry with Browser"}));
    expect(createWebSpeechEngine).toHaveBeenCalledOnce();
    expect(screen.getByText("A blue square.")).toBeTruthy();
    expect(saveSession).not.toHaveBeenCalled();
  });

  it("scores one normal final transcript even when onEnd follows", async () => {
    await startWhisper();
    fireEvent.click(screen.getByRole("button", { name: "Done Speaking" }));
    await act(async () => {
      engine.onResult?.({ transcript: "A red circle.", isFinal: true, confidence: 1 });
      engine.onEnd?.();
    });

    expect(screen.queryByText(/No recitation captured/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(saveSession).toHaveBeenCalledTimes(1));
    expect(saveSession).toHaveBeenCalledWith(
      expect.objectContaining({ linesAttempted: 1 }),
      [expect.objectContaining({ lineIndex: 0 })],
    );
  });

  it("offers explicit recovery for an empty final result without saving or re-recording", async () => {
    await startWhisper();
    fireEvent.click(screen.getByRole("button", { name: "Done Speaking" }));
    await act(async () => {
      engine.onResult?.({ transcript: "", isFinal: true, confidence: 0 });
      engine.onEnd?.();
    });

    expect(screen.getByText(/No recitation captured/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try Again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Type Instead" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skip" })).toBeTruthy();
    expect(saveSession).not.toHaveBeenCalled();
    expect(engine.start).toHaveBeenCalledTimes(1);
  });

  it("actually restarts recording after empty recovery without recording a phantom score", async () => {
    await startWhisper();
    fireEvent.click(screen.getByRole("button", { name: "Done Speaking" }));
    await act(async () => {
      engine.onResult?.({ transcript: "", isFinal: true, confidence: 0 });
      engine.onEnd?.();
    });
    const oldEnd = engine.onEnd;
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    await waitFor(() => expect(engine.start).toHaveBeenCalledTimes(2));
    await act(async () => { oldEnd?.(); });
    expect(screen.getByRole("button", { name: "Done Speaking" })).toBeTruthy();
    expect(saveSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Done Speaking" }));
    await act(async () => {
      engine.onResult?.({ transcript: "A red circle.", isFinal: true, confidence: 1 });
      engine.onEnd?.();
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(saveSession).toHaveBeenCalledTimes(1));
    expect(saveSession).toHaveBeenCalledWith(
      expect.objectContaining({ linesAttempted: 1 }),
      [expect.objectContaining({ lineIndex: 0 })],
    );
  });

  it("treats a whitespace-only final result as empty recovery", async () => {
    await startWhisper();
    await act(async () => {
      engine.onResult?.({ transcript: "   ", isFinal: true, confidence: 0 });
      engine.onEnd?.();
    });

    expect(screen.getByText(/No recitation captured/)).toBeTruthy();
    expect(saveSession).not.toHaveBeenCalled();
  });

  it("sets transcribing before a synchronous Whisper stop completion", async () => {
    await startWhisper();
    engine.stop.mockImplementationOnce(() => {
      engine.onResult?.({ transcript: "", isFinal: true, confidence: 0 });
      engine.onEnd?.();
    });

    fireEvent.click(screen.getByRole("button", { name: "Done Speaking" }));

    expect(screen.getByText(/No recitation captured/)).toBeTruthy();
    expect(engine.stop).toHaveBeenCalledTimes(1);
  });

  it("ignores late result and end callbacks after global Stop", async () => {
    await startWhisper();
    const lateResult = engine.onResult;
    const lateEnd = engine.onEnd;

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await act(async () => {
      lateResult?.({ transcript: "A blue square", isFinal: true, confidence: 1 });
      lateEnd?.();
    });

    expect(screen.getByText("Choose Your Role")).toBeTruthy();
    expect(saveSession).not.toHaveBeenCalled();
  });
});
