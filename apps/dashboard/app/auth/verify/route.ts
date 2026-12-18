import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, apiBase, publicOrigin } from "@/lib/session";

/** Magic-link landing: exchanges the one-time token for a session cookie. */
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token") ?? "";
  const res = await fetch(`${apiBase()}/v1/auth/verify`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
    cache: "no-store",
  });
  const origin = publicOrigin(req);
  if (!res.ok) return NextResponse.redirect(new URL("/login?error=link", origin));
  const body = (await res.json()) as { token: string; expiresAt: string; isNew: boolean };
  const out = NextResponse.redirect(new URL(body.isNew ? "/profiles?welcome=1" : "/profiles", origin));
  out.cookies.set(SESSION_COOKIE, body.token, {
    httpOnly: true,
    secure: origin.startsWith("https:"),
    sameSite: "lax",
    path: "/",
    expires: new Date(body.expiresAt),
  });
  return out;
}
