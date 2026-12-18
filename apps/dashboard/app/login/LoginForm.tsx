"use client";

import Link from "next/link";
import { useActionState } from "react";
import { requestMagicLink } from "./actions";

export function LoginForm({ linkError }: { linkError: boolean }) {
  const [state, action, pending] = useActionState(requestMagicLink, null);
  if (state?.ok) {
    return <p className="rounded-xl bg-moss/10 p-4 text-sm font-medium text-moss">{state.message}</p>;
  }
  return (
    <form action={action} className="space-y-4">
      {linkError && <p className="rounded-xl bg-leash/10 p-3 text-sm text-leash">That sign-in link is invalid or has expired. Request a new one.</p>}
      <div>
        <label htmlFor="email" className="label">Email</label>
        <input id="email" name="email" type="email" required autoComplete="email" placeholder="you@example.com" className="input" />
      </div>
      <label className="flex items-start gap-2 text-sm text-bark-2">
        <input type="checkbox" name="terms" required className="mt-1 accent-beagle" />
        <span>
          I agree to the <Link href="/terms" className="font-semibold text-beagle-dark underline">Terms of Use</Link>, including that I am
          responsible for following the terms of every site my agents visit.
        </span>
      </label>
      {state && !state.ok && <p className="text-sm text-leash">{state.message}</p>}
      <button type="submit" disabled={pending} className="btn-primary w-full">
        {pending ? "Sending…" : "Email me a sign-in link"}
      </button>
    </form>
  );
}
