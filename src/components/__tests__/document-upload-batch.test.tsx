import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  decryptMRAM: vi.fn(),
  saveMRAMDocuments: vi.fn(),
  unzip: vi.fn(),
}));
vi.mock("fflate", () => ({ unzip: mocks.unzip }));
vi.mock("@/lib/mram-format", () => ({
  decryptMRAM: mocks.decryptMRAM,
  isMRAMFile: vi.fn(() => true),
  MRAMExpiredError: class MRAMExpiredError extends Error {},
}));
vi.mock("@/lib/storage", () => ({ saveMRAMDocuments: mocks.saveMRAMDocuments }));

import DocumentUpload from "../DocumentUpload";

const documentFor = (degree: string) => ({
  format: "MRAM" as const, version: 1,
  metadata: { jurisdiction: "Synthetic", degree, ceremony: "Opening", checksum: "" },
  roles: {}, sections: [{ id: "s", title: "Opening" }],
  lines: [{ id: 1, section: "s", role: "WM", gavels: 0, action: null, cipher: "c", plain: "p" }],
});

function zipFile() {
  return new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "rituals.zip", { type: "application/zip" });
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("allows Files to select unknown file types and guides iPhone users", async () => {
  render(<DocumentUpload onDocumentSaved={vi.fn()} />);
  const picker = document.getElementById("file-input")!;
  expect(picker.hasAttribute("accept")).toBe(false);
  expect(screen.getByText(/Save to Files/)).toBeTruthy();
  mocks.unzip.mockImplementationOnce((_bytes, cb) => cb(null, {"sample.mram":new Uint8Array([1])}));
  const file = new File([new Uint8Array([80,75,3,4])], "download", {type:"application/octet-stream"});
  fireEvent.change(picker, {target:{files:[file]}});
  expect(await screen.findByPlaceholderText("Lodge passphrase")).toBeTruthy();
  expect(mocks.unzip).toHaveBeenCalledOnce();
});

describe("ZIP batch import", () => {
  it("decrypts every entry before saving, then retries without duplicates", async () => {
    const first = documentFor("EA");
    const second = documentFor("FC");
    mocks.unzip.mockImplementation((_bytes: Uint8Array, callback: (error: Error | null, entries: Record<string, Uint8Array>) => void) => callback(null, {
      "b.mram": new Uint8Array([2]), "a.mram": new Uint8Array([1]),
    }));
    mocks.decryptMRAM
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error("wrong passphrase"));
    mocks.saveMRAMDocuments.mockResolvedValue(["id-a", "id-b"]);

    const onSaved = vi.fn();
    render(<DocumentUpload onDocumentSaved={onSaved} />);
    fireEvent.change(document.getElementById("file-input")!, { target: { files: [zipFile()] } });
    const passphrase = await screen.findByPlaceholderText("Lodge passphrase");
    fireEvent.change(passphrase, { target: { value: "secret" } });
    fireEvent.submit(passphrase.closest("form")!);

    await screen.findByText("wrong passphrase");
    expect(mocks.saveMRAMDocuments).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();

    mocks.decryptMRAM.mockReset();
    mocks.decryptMRAM.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    fireEvent.change(screen.getByPlaceholderText("Lodge passphrase"), { target: { value: "secret" } });
    fireEvent.submit(screen.getByPlaceholderText("Lodge passphrase").closest("form")!);

    await waitFor(() => expect(mocks.saveMRAMDocuments).toHaveBeenCalledTimes(1));
    expect(mocks.saveMRAMDocuments).toHaveBeenCalledWith([first, second]);
    expect(onSaved).toHaveBeenCalledWith("id-a", "2 rituals", 2, 2);
  });
});
