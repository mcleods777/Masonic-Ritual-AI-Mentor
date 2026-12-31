// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { signSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth";
import { GET } from "../route";

const readBlob = vi.hoisted(() => vi.fn());
vi.mock("@vercel/blob", () => ({ get: readBlob }));
const member = "sample@example.org";
const item = { id: "demo", title: "Sample", sha256: "a".repeat(64), bytes: 4, count: 1 };
const entry = { ...item, members: [member] };
const get = async (query = "", email = member) => {
  const req = new NextRequest("https://example.org/api/library" + query);
  if (email) req.cookies.set(SESSION_COOKIE_NAME, await signSessionToken(email));
  return GET(req);
};
beforeEach(() => {
  vi.stubEnv("JWT_SECRET", "x".repeat(48));
  vi.stubEnv("LODGE_ALLOWLIST", member + ",other@example.org");
  vi.stubEnv("RITUAL_LIBRARY", JSON.stringify([entry]));
  vi.stubEnv("BLOB_STORE_ID", "store_demo");
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", undefined);
  readBlob.mockReset();
});
afterEach(() => { vi.unstubAllEnvs(); });
it("does not trust a supplied email, a removed member or a guessed ID", async () => {
  expect((await get("?email=" + member, "")).status).toBe(401);
  expect(await (await get("", "other@example.org")).json()).toEqual([]);
  expect((await get("?id=demo", "other@example.org")).status).toBe(404);
  expect((await get("?id=unknown")).status).toBe(404);
  vi.stubEnv("LODGE_ALLOWLIST", "");
  expect((await get("?id=demo")).status).toBe(403);
  expect(readBlob).not.toHaveBeenCalled();
});
it("returns only public fields and streams the assigned private object without caching", async () => {
  expect(await (await get()).json()).toEqual([item]);
  readBlob.mockResolvedValue({ statusCode: 200, headers: new Headers(), stream: new Response("data").body });
  const res = await get("?id=demo");
  expect(await res.text()).toBe("data");
  expect(res.headers.get("Cache-Control")).toContain("no-store");
  expect(readBlob).toHaveBeenCalledWith("demo.zip", {
    access: "private", storeId: "store_demo", useCache: false, abortSignal: expect.any(AbortSignal),
  });
});
it("tracks the active allowlist for both catalog and downloads, never a wildcard", async () => {
  const grant = { ...item, members: "active-allowlist" };
  vi.stubEnv("RITUAL_LIBRARY", JSON.stringify([grant]));
  const later = "later@example.org";
  expect(await (await get()).json()).toEqual([item]);
  expect((await get("?id=demo", later)).status).toBe(403);
  vi.stubEnv("LODGE_ALLOWLIST", later);
  expect((await get()).status).toBe(403);
  expect((await get("?id=demo")).status).toBe(403);
  expect((await get("?id=demo", "")).status).toBe(401);
  expect(readBlob).not.toHaveBeenCalled();
  readBlob.mockResolvedValue({ statusCode: 200, headers: new Headers(), stream: new Response("data").body });
  expect(await (await get("", later)).json()).toEqual([item]);
  expect(await (await get("?id=demo", later)).text()).toBe("data");
  vi.stubEnv("RITUAL_LIBRARY", JSON.stringify([{ ...item, members: "*" }]));
  expect((await get("", later)).status).toBe(503);
});
it("rejects missing, stale and wrong-size objects and missing store configuration", async () => {
  readBlob.mockResolvedValueOnce(null).mockResolvedValueOnce({ statusCode: 304 })
    .mockResolvedValueOnce({ statusCode: 200, headers: new Headers({ "content-length": "2" }), stream: new Response("xx").body });
  for (let i = 0; i < 3; i++) expect((await get("?id=demo")).status).toBe(502);
  vi.stubEnv("BLOB_STORE_ID", undefined);
  expect((await get("?id=demo")).status).toBe(503);
  expect(readBlob).toHaveBeenCalledTimes(3);
});
it("fails closed for duplicate grants and upstream errors", async () => {
  readBlob.mockRejectedValue(new Error("sensitive"));
  expect((await get("?id=demo")).status).toBe(502);
  vi.stubEnv("RITUAL_LIBRARY", JSON.stringify([entry, entry]));
  expect((await get()).status).toBe(503);
});
