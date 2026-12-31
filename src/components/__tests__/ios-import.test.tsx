import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { zipSync, strToU8 } from "fflate";
import DocumentUpload from "../DocumentUpload";

afterEach(cleanup);

it("opens Files once without a type filter and recognizes an unnamed ZIP by content", async () => {
  render(<DocumentUpload onDocumentSaved={vi.fn()} />);
  const input = document.getElementById("file-input")!;
  expect(input.hasAttribute("accept")).toBe(false);
  const open = vi.spyOn(input, "click");
  fireEvent.click(screen.getByRole("button", {name: "Choose file"}));
  expect(open).toHaveBeenCalledOnce();
  expect(screen.getByText(/Save to Files/)).toBeTruthy();
  const zip = zipSync({"sample.mram": strToU8("MRAM-test-header")});
  const file = new File([new Uint8Array(zip)], "download", {type:"application/octet-stream"});
  fireEvent.change(input, {target:{files:[file]}});
  expect(await screen.findByPlaceholderText("Lodge passphrase")).toBeTruthy();
});

it("rejects non-ritual bytes even with a ritual extension", async () => {
  render(<DocumentUpload onDocumentSaved={vi.fn()} />);
  fireEvent.change(document.getElementById("file-input")!, {target:{files:[new File(["not a ritual"], "example.mram")]}});
  expect(await screen.findByText(/not a valid .mram/)).toBeTruthy();
  expect(screen.queryByPlaceholderText("Lodge passphrase")).toBeNull();
});
