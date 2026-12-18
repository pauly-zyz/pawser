import type { Metadata } from "next";
import { CopyButton } from "@/components/CopyButton";
import { Mascot } from "@/components/Mascot";
import { api } from "@/lib/session";
import type { Billing, Me } from "@/lib/types";

export const metadata: Metadata = { title: "Billing" };

const usd = (atomic: string, decimals: number) => (Number(BigInt(atomic)) / 10 ** decimals).toLocaleString(undefined, { maximumFractionDigits: 6 });
const kindLabel: Record<string, string> = { grant: "Free credits", payment: "x402 payment", usage: "Browser time", adjustment: "Adjustment" };

export default async function BillingPage() {
  const [b, me] = await Promise.all([api<Billing>("/v1/billing"), api<Me>("/v1/me")]);
  const p = b.pricing;
  const hourly = p.enabled ? usd((BigInt(p.pricePerMinuteAtomic) * 60n).toString(), p.decimals) : null;
  const topupUrl = me.mcpUrl.replace(/\/mcp$/, "/v1/credits/topup");
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-extrabold">Billing</h1>

      <div className="grid gap-4 md:grid-cols-3">
        <div className="card flex items-center gap-4 md:col-span-1">
          <Mascot scene={b.creditMinutes > 0 ? "sniffing" : "sleeping"} size={110} />
          <div>
            <p className="label">Balance</p>
            <p className="text-3xl font-extrabold text-beagle-dark">{b.creditMinutes} <span className="text-base">min</span></p>
            <p className="text-xs text-bark-3">Charged per started minute while a browser runs. Paused = free.</p>
          </div>
        </div>
        <div className="card space-y-2 md:col-span-2">
          <p className="label">Top up with x402</p>
          {p.enabled ? (
            <>
              <p className="text-sm text-bark-2">
                {usd(p.pricePerMinuteAtomic, p.decimals)} USDG per minute (≈ {hourly} USDG / hour) on <code className="font-mono">{p.network}</code>.
                x402 clients pay automatically: when credits run out, <code className="font-mono">/mcp</code> answers <b>HTTP 402</b> with payment
                requirements and the client retries with a signed <code className="font-mono">PAYMENT-SIGNATURE</code>.
              </p>
              <div className="flex items-center gap-2 text-xs">
                <code className="flex-1 truncate rounded-lg bg-cream px-3 py-2 font-mono">POST {topupUrl}?minutes={p.topupMinutes}</code>
                <CopyButton text={`${topupUrl}?minutes=${p.topupMinutes}`} />
              </div>
              <p className="text-xs text-bark-3">USDG: <span className="font-mono">{p.asset}</span> · Treasury: <span className="font-mono">{p.payTo}</span></p>
            </>
          ) : (
            <p className="text-sm text-bark-3">Payments are not configured on this server yet.</p>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="card !p-0">
          <h2 className="border-b border-cream-3 px-5 py-3 text-sm font-extrabold">Credit history</h2>
          <ul className="divide-y divide-cream-2 text-sm">
            {b.ledger.length === 0 && <li className="px-5 py-3 text-bark-3">Nothing yet.</li>}
            {b.ledger.map((e) => (
              <li key={e.id} className="flex justify-between px-5 py-2.5">
                <span>
                  {kindLabel[e.kind] ?? e.kind}
                  <span className="ml-2 text-xs text-bark-3">{new Date(e.createdAt).toLocaleString()}</span>
                </span>
                <span className={`font-bold ${e.deltaMinutes >= 0 ? "text-moss" : "text-bark-2"}`}>
                  {e.deltaMinutes >= 0 ? "+" : ""}{e.deltaMinutes} min
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div className="card !p-0">
          <h2 className="border-b border-cream-3 px-5 py-3 text-sm font-extrabold">Payments</h2>
          <ul className="divide-y divide-cream-2 text-sm">
            {b.payments.length === 0 && <li className="px-5 py-3 text-bark-3">No payments yet.</li>}
            {b.payments.map((x) => (
              <li key={x.id} className="px-5 py-2.5">
                <div className="flex justify-between">
                  <span className="font-semibold">{usd(x.amountAtomic, p.decimals)} USDG → +{x.minutes} min</span>
                  <span className="text-xs font-bold uppercase text-moss">{x.status}</span>
                </div>
                <div className="truncate font-mono text-xs text-bark-3" title={x.txHash}>
                  {x.txHash} · {x.scheme} · {new Date(x.createdAt).toLocaleString()}
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
