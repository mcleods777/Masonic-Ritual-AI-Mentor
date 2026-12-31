import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
const mocks = vi.hoisted(() => ({ list: vi.fn(), sections: vi.fn(), unmount: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("doc=synthetic") }));
vi.mock("@/lib/storage", () => ({ listDocuments: mocks.list, getDocumentSections: mocks.sections }));
vi.mock("@/components/RehearsalMode", () => ({ default: function Rehearsal() { React.useEffect(() => mocks.unmount, []); return <div>Active synthetic rehearsal</div>; } }));
vi.mock("@/components/ListenMode", () => ({ default: () => <div>Active synthetic listening</div> }));
import PracticePage from "../page";
const doc = { id: "synthetic", title: "Synthetic document", createdAt: "2030-01-01T00:00:00.000Z", sectionCount: 2, isMRAM: true };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.sections.mockResolvedValue([{ id: "1", speaker: "A" }, { id: "2", speaker: "B" }]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("warns about unknown legacy expiration without blocking existing content", async () => {
  mocks.list.mockResolvedValue([doc]);
  render(<PracticePage />);
  expect(await screen.findByText(/Expiration unknown/)).toBeTruthy();
  expect(await screen.findByText("Active synthetic rehearsal")).toBeTruthy();
});

it("locks expired documents without loading their sections", async () => {
  mocks.list.mockResolvedValue([{ ...doc, lifecycleVersion: 1, expiresAt: "2000-01-01T00:00:00.000Z" }]);
  render(<PracticePage />);
  expect(await screen.findByText(/This document has expired/)).toBeTruthy();
  expect(mocks.sections).not.toHaveBeenCalled();
  expect(screen.queryByText("Active synthetic rehearsal")).toBeNull();
});

it("unmounts active playback when expiration arrives", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
  mocks.list.mockResolvedValue([{ ...doc, lifecycleVersion: 1, expiresAt: "2030-01-01T00:00:01.000Z" }]);
  await act(async () => { render(<PracticePage />); });
  expect(screen.getByText("Active synthetic rehearsal")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.queryByText("Active synthetic rehearsal")).toBeNull();
  expect(mocks.unmount).toHaveBeenCalled();
  expect(screen.getByText(/This document has expired/)).toBeTruthy();
});

it("locks malformed lifecycle metadata rather than treating it as legacy", async () => {
  mocks.list.mockResolvedValue([{ ...doc, lifecycleVersion: 1, expiresAt: "not-a-date" }]);
  render(<PracticePage />);
  expect(await screen.findByText(/invalid expiration metadata/)).toBeTruthy();
  expect(mocks.sections).not.toHaveBeenCalled();
});

it("checks expiration when a suspended page becomes visible", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
  mocks.list.mockResolvedValue([{ ...doc, lifecycleVersion: 1, expiresAt: "2030-01-01T00:10:00.000Z" }]);
  await act(async () => { render(<PracticePage />); });
  expect(screen.getByText("Active synthetic rehearsal")).toBeTruthy();
  await act(async () => {
    vi.setSystemTime(new Date("2030-01-01T00:20:00Z"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(screen.queryByText("Active synthetic rehearsal")).toBeNull();
  expect(screen.getByText(/This document has expired/)).toBeTruthy();
});

it("shows a recoverable storage error instead of a false empty state", async () => {
  mocks.list.mockRejectedValue(new Error("synthetic storage failure"));
  render(<PracticePage />);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("No Documents Uploaded")).toBeNull();
  mocks.list.mockResolvedValue([doc]);
  fireEvent.click(screen.getByRole("button", { name: /retry/i }));
  await waitFor(() => expect(screen.getByText("Active synthetic rehearsal")).toBeTruthy());
});
