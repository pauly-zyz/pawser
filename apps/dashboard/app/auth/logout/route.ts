import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, apiBase, publicOrigin, sessionToken } from "@/lib/session";

export async function POST(req: NextRequest) {
  const token = await sessionToken();
  if (token) {
    await fetch(`${apiBase()}/v1/auth/logout`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => undefined);
  }
  const out = NextResponse.redirect(new URL("/", publicOrigin(req)), { status: 303 });
  out.cookies.delete(SESSION_COOKIE);
  return out;
}
