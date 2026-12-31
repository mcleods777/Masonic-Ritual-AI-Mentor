import React from "react";
import { expect, it, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ list: vi.fn(), sections: vi.fn(), query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(mocks.query) }));
vi.mock("@/lib/storage", () => ({ listDocuments: mocks.list, getDocumentSections: mocks.sections }));
vi.mock("@/components/RehearsalMode", () => ({ default: () => <div>Active synthetic rehearsal</div> }));
vi.mock("@/components/ListenMode", () => ({ default: () => <div>Active synthetic listening</div> }));
import PracticePage from "../page";

it("shows the Lodge entry and a recovery link while loading the library", () => {
  mocks.list.mockReturnValueOnce(new Promise(() => {}));
  render(<PracticePage />);
  expect(screen.getByRole("heading", {name:"Practice room"}).closest(".lodge-entry")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("Opening");
  expect(screen.getByRole("link", {name:"Reload practice"})).toBeTruthy();
});

it("offers retry when the library stops responding", async () => {
  vi.useFakeTimers();
  try {
    mocks.list.mockReturnValueOnce(new Promise(() => {}));
    render(<PracticePage />);
    const { act } = await import("@testing-library/react");
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(screen.getByRole("button", {name:"Retry"})).toBeTruthy();
  } finally { vi.useRealTimers(); }
});

it("guides first-time visitors from practice to their file", async () => {
  mocks.query = "";
  mocks.list.mockResolvedValueOnce([]);
  render(<PracticePage />);
  expect(await screen.findByRole("heading", {level: 1, name: "Practice room"})).toBeTruthy();
  expect((await screen.findByRole("link", {name: "Upload Ritual"})).getAttribute("href")).toBe("/upload");
});

const docs = [
  { id: "synthetic", title: "Entered Apprentice Opening", createdAt: "2030-01-01T00:00:00.000Z", sectionCount: 2, isMRAM: true },
  { id: "second", title: "Entered Apprentice Closing", createdAt: "2030-01-01T00:00:00.000Z", sectionCount: 2, isMRAM: true },
];

beforeEach(() => {
  mocks.query = "doc=synthetic";
  mocks.list.mockResolvedValue(docs);
  mocks.sections.mockResolvedValue([{ id: "1", speaker: "WM", text: "Welcome" }, { id: "2", speaker: "Ch", text: "Prayer" }]);
});
afterEach(() => cleanup());

it("presents ritual title, section context, and labeled document switcher", async () => {
  render(<PracticePage />);
  expect(await screen.findByRole("heading", { name: "Entered Apprentice Opening" })).toBeTruthy();
  expect(screen.getByText("Practice workspace")).toBeTruthy();
  expect(screen.getByText("Practice / Entered Apprentice Opening")).toBeTruthy();
  expect(screen.getByLabelText("Switch ritual document")).toBeTruthy();
});

it("exposes compact mode tabs with an explicit active state", async () => {
  render(<PracticePage />);
  expect((await screen.findByRole("tab", { name: "Rehearsal" })).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: "Listen" }).getAttribute("aria-selected")).toBe("false");
});
