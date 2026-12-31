import { afterEach, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { encryptMRAM } from "@/lib/mram-format";
import { listDocuments } from "@/lib/storage";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { zipSync } from "fflate";
import { createHash } from "node:crypto";
import { fetchApi } from "@/lib/api-fetch";
import { saveMRAMDocuments } from "@/lib/storage";
import RitualLibrary from "../RitualLibrary";
vi.mock("@/lib/api-fetch", () => ({ fetchApi: vi.fn() }));
vi.mock("@/lib/storage", { spy: true });

afterEach(() => { cleanup(); vi.clearAllMocks(); });
it("rejects a truncated ZIP then retries and imports locally without a file picker", async () => {
  const bytes = await encryptMRAM({ format: "MRAM", version: 1,
    metadata: { jurisdiction: "QA", degree: "Demo", ceremony: "Example", checksum: "" },
    roles: { guide: "Guide" }, sections: [{ id: "qa", title: "QA" }],
    lines: [{ id: 1, section: "qa", role: "guide", gavels: 0, action: null, cipher: "H", plain: "Hello" }],
  }, "local only");
  const zip = new Uint8Array(zipSync({"one.mram":new Uint8Array(bytes)}));
  const sha256 = createHash("sha256").update(zip).digest("hex");
  vi.mocked(fetchApi).mockResolvedValueOnce(Response.json([{id:"demo",title:"Example",count:1,bytes:zip.length,sha256}]))
    .mockResolvedValueOnce(new Response("bad")).mockResolvedValueOnce(new Response(zip));
  const done = vi.fn();
  render(<RitualLibrary documents={[]} onSaved={done} />);
  fireEvent.click(await screen.findByText("Add to My Library"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(saveMRAMDocuments).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Add to My Library"));
  fireEvent.change(await screen.findByPlaceholderText("Lodge passphrase"),{target:{value:"local only"}});
  fireEvent.click(screen.getByText("Unlock"));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(await listDocuments()).toMatchObject([{ title: "Demo - Example" }]);
  expect(fetchApi).toHaveBeenCalledTimes(3);
  expect(saveMRAMDocuments).toHaveBeenCalledWith(expect.any(Array),sha256);
  expect(document.querySelector('input[type="file"]')).toBeNull();
});
