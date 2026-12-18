import Link from "next/link";
import { redirect } from "next/navigation";
import { Brand } from "@/components/Brand";
import { PawIcon } from "@/components/Mascot";
import { ApiError, api, sessionToken } from "@/lib/session";
import type { Me } from "@/lib/types";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  if (!(await sessionToken())) redirect("/login");
  let me: Me;
  try {
    me = await api<Me>("/v1/me");
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) redirect("/login");
    throw e;
  }
  return (
    <div className="mx-auto max-w-6xl px-6 py-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-6">
          <Brand href="/profiles" />
          <nav className="flex gap-1 text-sm font-semibold">
            <Link href="/profiles" className="rounded-lg px-3 py-1.5 text-bark-2 hover:bg-cream-2 hover:text-bark">Profiles</Link>
            <Link href="/keys" className="rounded-lg px-3 py-1.5 text-bark-2 hover:bg-cream-2 hover:text-bark">API keys</Link>
            <Link href="/billing" className="rounded-lg px-3 py-1.5 text-bark-2 hover:bg-cream-2 hover:text-bark">Billing</Link>
          </nav>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <Link href="/billing" className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 font-bold text-beagle-dark ring-1 ring-cream-3">
            <PawIcon size={14} /> {me.creditMinutes} min
          </Link>
          <span className="hidden text-bark-3 md:inline">{me.user.email}</span>
          <form action="/auth/logout" method="post">
            <button className="btn-secondary !px-3 !py-1.5">Sign out</button>
          </form>
        </div>
      </header>
      <main className="mt-8">{children}</main>
    </div>
  );
}
