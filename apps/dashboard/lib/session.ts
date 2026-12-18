import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

export const SESSION_COOKIE = "pawser_session";

export function apiBase(): string {
  const url = process.env.PAWSER_API_URL;
  if (!url) throw new Error("PAWSER_API_URL is not set");
  return url.replace(/\/$/, "");
}

export async function sessionToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Server-side call to the Pawser API with the user's session. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await sessionToken();
  const res = await fetch(apiBase() + path, {
    ...init,
    cache: "no-store",
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
  const body = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
  // Expired or revoked session: send the user to sign in again.
  if (res.status === 401) redirect("/login");
  if (!res.ok) throw new ApiError(res.status, body?.error?.code ?? "error", body?.error?.message ?? res.statusText);
  return body as T;
}

/**
 * Public origin of the dashboard as the browser sees it. Behind a proxy or in
 * standalone mode, request.url can carry the bind address (0.0.0.0), so use
 * the Host / X-Forwarded-* headers instead.
 */
export function publicOrigin(req: { headers: Headers; nextUrl: URL }): string {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? req.nextUrl.host;
  const proto = req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "");
  return `${proto}://${host}`;
}
