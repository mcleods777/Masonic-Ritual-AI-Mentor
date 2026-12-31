import { get } from "@vercel/blob";
import type { NextRequest } from "next/server";
import { isEmailAllowed, looksLikeEmail, SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import type { LibraryPackage } from "@/lib/library-package";

const headers = {
  "Cache-Control": "private, no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};
const deny = (status: number) => new Response(null, { status, headers });

function assigned(email: string): LibraryPackage[] {
  const entries = JSON.parse(process.env.RITUAL_LIBRARY || "[]");
  if (!Array.isArray(entries)) throw new Error("Invalid manifest");
  const seen = new Set<string>();
  const items: LibraryPackage[] = [];
  for (const { id, title, bytes, count, sha256, members } of entries) {
    if (typeof id !== "string" || !/^[a-z0-9-]{1,64}$/.test(id) || seen.has(id) ||
        typeof title !== "string" || !title.trim() || title.length > 120 ||
        !Number.isSafeInteger(bytes) || bytes < 1 || bytes > 128 * 1024 * 1024 ||
        !Number.isSafeInteger(count) || count < 1 || count > 32 ||
        typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) ||
        (members !== "active-allowlist" && (!Array.isArray(members) || !members.every(looksLikeEmail)))) {
      throw new Error("Invalid manifest entry");
    }
    seen.add(id);
    // GET verifies membership before either listing or streaming.
    if (members === "active-allowlist" || members.some((m: string) => m.trim().toLowerCase() === email)) {
      items.push({ id, title, bytes, count, sha256 });
    }
  }
  return items;
}

export async function GET(request: NextRequest) {
  const session = await verifySessionToken(request.cookies.get(SESSION_COOKIE_NAME)?.value);
  if (!session) return deny(401);
  if (!isEmailAllowed(session.email)) return deny(403);
  let items: LibraryPackage[];
  try { items = assigned(session.email.trim().toLowerCase()); }
  catch { return deny(503); }
  const id = request.nextUrl.searchParams.get("id");
  const item = items.find(entry => entry.id === id);
  if (id !== null && !item) return deny(404);
  const storeId = process.env.BLOB_STORE_ID;
  if (items.length && (!storeId || !/^(?:store_)?[a-zA-Z0-9-]+$/.test(storeId))) return deny(503);
  if (!item) return Response.json(items, { headers });
  try {
    const upstream = await get(`${item.id}.zip`, {
      access: "private", storeId, useCache: false, abortSignal: request.signal,
    });
    if (!upstream || upstream.statusCode !== 200) return deny(502);
    if (upstream.headers.has("content-length") && Number(upstream.headers.get("content-length")) !== item.bytes) {
      await upstream.stream.cancel();
      return deny(502);
    }
    return new Response(upstream.stream, { headers: { ...headers, "Content-Type": "application/zip" } });
  } catch { return deny(502); }
}
