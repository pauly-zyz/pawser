import Link from "next/link";
import { Brand } from "@/components/Brand";
import { Mascot, PawIcon } from "@/components/Mascot";

const features = [
  { title: "Stays logged in", body: "Every agent gets its own Chrome profile. Cookies, storage and open tabs survive pauses and restarts, encrypted at rest." },
  { title: "One MCP endpoint", body: "Point Claude Code, Claude Desktop or any MCP client at /mcp. Snapshot-first tools with element refs." },
  { title: "Watch & take over", body: "Live view in the dashboard. Take the leash for logins, 2FA or captchas, then hand control back." },
  { title: "Pay per minute", body: "Browsers pause when idle, so you only pay for active minutes. Top up with USDG via x402 on Robinhood Chain." },
];

export default function Home() {
  return (
    <main className="mx-auto max-w-5xl px-6 py-8">
      <header className="flex items-center justify-between">
        <Brand />
        <nav className="flex items-center gap-3 text-sm">
          <Link href="/terms" className="text-bark-2 hover:text-bark">Terms</Link>
          <Link href="/login" className="btn-primary">Sign in</Link>
        </nav>
      </header>

      <section className="mt-16 grid items-center gap-10 md:grid-cols-[1.2fr_1fr]">
        <div>
          <p className="inline-flex items-center gap-2 rounded-full bg-cream-2 px-3 py-1 text-xs font-semibold text-beagle-dark">
            <PawIcon size={14} /> Persistent cloud browsers for AI agents
          </p>
          <h1 className="mt-4 text-4xl font-extrabold leading-tight tracking-tight md:text-5xl">
            A loyal browser that <span className="text-beagle">remembers</span> where it has been.
          </h1>
          <p className="mt-4 max-w-prose text-bark-2">
            Pawser gives each agent its own Chrome in the cloud that stays signed in. Lighter than a full desktop VM: just the
            browser, so it is cheaper and wakes up fast.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/login" className="btn-primary">Get free minutes</Link>
            <a href="#how" className="btn-secondary">How it works</a>
          </div>
        </div>
        <div className="card flex justify-center py-8">
          <Mascot scene="sniffing" size={300} />
        </div>
      </section>

      <section id="how" className="mt-16 grid gap-4 md:grid-cols-2">
        {features.map((f) => (
          <div key={f.title} className="card">
            <h3 className="flex items-center gap-2 font-bold"><PawIcon size={16} className="text-beagle" />{f.title}</h3>
            <p className="mt-2 text-sm text-bark-2">{f.body}</p>
          </div>
        ))}
      </section>

      <section className="mt-10 card">
        <h3 className="font-bold">Connect your agent</h3>
        <pre className="code mt-3 overflow-x-auto">{`{ "mcpServers": { "pawser": { "url": "https://<your-pawser>/mcp", "headers": { "Authorization": "Bearer <API_KEY>" } } } }`}</pre>
      </section>

      <footer className="mt-16 flex items-center justify-between border-t border-cream-3 py-6 text-xs text-bark-3">
        <span>© Pawser · $PAWSR</span>
        <Link href="/terms" className="hover:text-bark">Terms of Use</Link>
      </footer>
    </main>
  );
}
