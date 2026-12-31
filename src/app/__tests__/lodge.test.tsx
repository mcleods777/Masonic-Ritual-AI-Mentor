import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Home from "../page";
const list = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({ listDocuments: list }));
afterEach(cleanup);
it("offers practice only for usable documents", async () => {
  list.mockResolvedValue([{ id: "a&b", title: "Sample", sectionCount: 2 },
    { id: "old", title: "Old", lifecycleVersion: 1, expiresAt: "2000-01-01" }]);
  render(<Home />);
  expect((await screen.findByRole("link", { name: /Practice Sample/ })).getAttribute("href")).toBe("/practice?doc=a%26b");
  const card = screen.getByRole("link", { name: "Practice Sample" });
  expect(card.contains(screen.getByRole("heading", { name: "Sample" }))).toBe(true);
  expect(card.textContent).toContain("2 sections");
  expect(screen.getByRole("heading", {name: "Old"}).closest("a")).toBeNull();
  expect(screen.queryByRole("link", { name: /Practice Old/ })).toBeNull();
});
