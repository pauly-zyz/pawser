import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Brand } from "@/components/Brand";
import { Mascot } from "@/components/Mascot";
import { sessionToken } from "@/lib/session";
import { LoginForm } from "./LoginForm";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await sessionToken()) redirect("/profiles");
  const { error } = await searchParams;
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6">
      <div className="mb-6 flex justify-center"><Brand /></div>
      <div className="card">
        <div className="flex justify-center"><Mascot scene="sleeping" size={180} /></div>
        <h1 className="mt-2 text-center text-xl font-extrabold">Sign in to Pawser</h1>
        <p className="mb-5 mt-1 text-center text-sm text-bark-3">No password. We email you a one-time link.</p>
        <LoginForm linkError={error === "link"} />
      </div>
    </main>
  );
}
