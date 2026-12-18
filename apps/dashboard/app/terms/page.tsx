import type { Metadata } from "next";
import { Brand } from "@/components/Brand";

export const metadata: Metadata = { title: "Terms of Use" };

export default function Terms() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-8">
      <Brand />
      <article className="card mt-8 space-y-4 text-sm leading-relaxed text-bark-2">
        <h1 className="text-2xl font-extrabold text-bark">Terms of Use</h1>
        <p className="text-xs text-bark-3">Last updated: December 2026</p>

        <h2 className="pt-2 text-base font-bold text-bark">1. What Pawser is</h2>
        <p>Pawser provides cloud-hosted web browsers that you, or software agents acting for you, control through an API and a dashboard.</p>

        <h2 className="pt-2 text-base font-bold text-bark">2. You are responsible for your agents</h2>
        <p>
          <strong>You are responsible for complying with the terms of service, acceptable-use policies, robots rules and applicable law of every
          website your agents access through Pawser.</strong> This includes rules about automated access, account sharing, scraping and rate
          limits. Actions taken by your agents are your actions.
        </p>

        <h2 className="pt-2 text-base font-bold text-bark">3. No evasion</h2>
        <p>
          Pawser does not offer bot-detection evasion, fingerprint spoofing or captcha-solving, and you may not use Pawser to circumvent access
          controls. When a site asks for a captcha, 2FA or a first login, a human must complete it through Take over.
        </p>

        <h2 className="pt-2 text-base font-bold text-bark">4. Prohibited use</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>Unauthorized access to accounts, systems or data, or attempts to reach private or internal networks.</li>
          <li>Fraud, phishing, spam, harassment, or distributing malware.</li>
          <li>Infringing intellectual property or privacy rights.</li>
          <li>Anything illegal where you, Pawser, or the target site operates.</li>
        </ul>

        <h2 className="pt-2 text-base font-bold text-bark">5. Your data</h2>
        <p>
          Browser profiles (cookies, storage, tabs) are encrypted at rest with a key unique to each profile. Action logs record which tools ran
          with sensitive values redacted; cookie contents are never logged. Deleting a profile deletes its stored data.
        </p>

        <h2 className="pt-2 text-base font-bold text-bark">6. Credits and payments</h2>
        <p>
          Usage is billed per started minute while a browser is running; paused browsers are not billed. Payments are made on-chain in USDG via
          the x402 protocol on Robinhood Chain and are final once confirmed. Free credits may change or end at any time.
        </p>

        <h2 className="pt-2 text-base font-bold text-bark">7. Service changes and termination</h2>
        <p>We may suspend accounts that violate these terms. The service is provided “as is” without warranties, to the extent permitted by law.</p>
      </article>
    </main>
  );
}
