import Link from "next/link";
import { Mascot } from "@/components/Mascot";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-6 text-center">
      <Mascot scene="confused" size={200} />
      <h1 className="mt-4 text-2xl font-extrabold">This trail went cold</h1>
      <p className="text-sm text-bark-3">We sniffed everywhere but could not find that page.</p>
      <Link href="/" className="btn-primary mt-6">Back home</Link>
    </main>
  );
}
