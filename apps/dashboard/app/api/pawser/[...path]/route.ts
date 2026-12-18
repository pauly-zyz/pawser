import { NextResponse, type NextRequest } from "next/server";
import { apiBase, publicOrigin, sessionToken } from "@/lib/session";

/**
 * Backend-for-frontend: client components call /api/pawser/<path>; the server
 * adds the session token from the HttpOnly cookie and forwards to the API.
 * Only the dashboard's REST surface is reachable this way.
 */
const ALLOWED = /^v1\/(me|profiles(\/[\w-]+(\/(open|pause|takeover|handback|logs|live-ticket))?)?|api-keys(\/[\w-]+)?|billing|events-ticket)$/;

async function forward(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const joined = path.join("/");
  if (!ALLOWED.test(joined)) return NextResponse.json({ error: { code: "not_found", message: "Not found" } }, { status: 404 });
  const token = await sessionToken();
  if (!token) return NextResponse.json({ error: { code: "unauthorized", message: "Sign in again" } }, { status: 401 });

  // Same-origin check against CSRF for state-changing calls.
  if (req.method !== "GET") {
    const origin = req.headers.get("origin");
    if (origin && origin !== publicOrigin(req)) {
      return NextResponse.json({ error: { code: "forbidden", message: "Cross-site request" } }, { status: 403 });
    }
  }

  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.text();
  const res = await fetch(`${apiBase()}/${joined}${req.nextUrl.search}`, {
    method: req.method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body || undefined,
    cache: "no-store",
  });
  return new NextResponse(res.body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json" } });
}

export { forward as GET, forward as POST, forward as PATCH, forward as DELETE };
