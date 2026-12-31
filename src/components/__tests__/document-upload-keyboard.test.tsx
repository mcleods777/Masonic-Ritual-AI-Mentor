import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import DocumentUpload from "../DocumentUpload";

afterEach(() => cleanup());

it("exposes one native Choose file button and does not double-open the picker", () => {
  render(<DocumentUpload onDocumentSaved={vi.fn()} />);

  const chooseFile = screen.getByRole("button", { name: "Choose file" });
  const fileInput = document.getElementById("file-input") as HTMLInputElement;
  const pickerClick = vi.spyOn(fileInput, "click").mockImplementation(() => {
    fileInput.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(chooseFile).toBeInstanceOf(HTMLButtonElement);
  fireEvent.click(chooseFile);
  expect(pickerClick).toHaveBeenCalledTimes(1);

  chooseFile.focus();
  expect(document.activeElement).toBe(chooseFile);
  expect(chooseFile.getAttribute("tabindex")).not.toBe("-1");
  expect(chooseFile.className).toMatch(/focus-visible:/);

  pickerClick.mockRestore();
});
