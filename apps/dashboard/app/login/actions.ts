"use server";

import { apiBase } from "@/lib/session";

export async function requestMagicLink(_prev: unknown, form: FormData): Promise<{ ok: boolean; message: string }> {
  const email = String(form.get("email") ?? "").trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, message: "Please enter a valid email address." };
  if (form.get("terms") !== "on") return { ok: false, message: "Please accept the Terms of Use." };
  const res = await fetch(`${apiBase()}/v1/auth/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
    cache: "no-store",
  });
  if (res.status === 429) return { ok: false, message: "Too many attempts. Wait a few minutes and try again." };
  if (!res.ok) return { ok: false, message: "Could not send the link. Try again later." };
  return { ok: true, message: `Woof! A sign-in link is on its way to ${email}.` };
}
