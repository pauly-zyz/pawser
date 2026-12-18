import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "../auth/auth.ts";
import { AppError } from "../errors.ts";
import { handlePaymentHeader, sendPaymentRequired } from "../billing/x402-http.ts";
import type { Services } from "../services.ts";

export async function billingRoutes(app: FastifyInstance, s: Services) {
  app.get("/v1/billing", { preHandler: requireAuth(s, ["session"]) }, async (req) => {
    const userId = req.auth!.userId;
    const [balance, ledger, payments, usage] = await Promise.all([
      s.ledger.balance(userId),
      s.db.creditLedgerEntry.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50 }),
      s.db.payment.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { id: true, scheme: true, chainId: true, txHash: true, payer: true, amountAtomic: true, minutes: true, status: true, createdAt: true },
      }),
      s.db.runtimeSession.findMany({
        where: { userId },
        orderBy: { startedAt: "desc" },
        take: 20,
        select: { id: true, profileId: true, startedAt: true, endedAt: true, billedMinutes: true, endReason: true },
      }),
    ]);
    // Usage entries are one row per minute; collapse them per session for display.
    const grouped = new Map<string, { kind: string; deltaMinutes: number; memo: string | null; createdAt: Date; id: string }>();
    for (const e of ledger) {
      const key = e.kind === "usage" ? e.idempotencyKey.split(":").slice(0, 2).join(":") : e.id;
      const g = grouped.get(key);
      if (g) g.deltaMinutes += e.deltaMinutes;
      else grouped.set(key, { id: e.id, kind: e.kind, deltaMinutes: e.deltaMinutes, memo: e.memo, createdAt: e.createdAt });
    }
    return { creditMinutes: balance, ledger: [...grouped.values()], payments, sessions: usage, pricing: s.payments.pricing() };
  });

  /**
   * x402 paid endpoint: buy credit minutes. Without a payment header it answers
   * 402 with the payment requirements; retry with PAYMENT-SIGNATURE to pay.
   */
  app.post("/v1/credits/topup", { preHandler: requireAuth(s, ["session", "api_key"]) }, async (req, reply) => {
    if (!s.payments.enabled) throw new AppError("payments_disabled", "Payments are not configured on this server.", 503);
    const { minutes } = z.object({ minutes: z.coerce.number().int().min(1).max(100_000).default(s.cfg.TOPUP_MINUTES) }).parse(req.query);
    const userId = req.auth!.userId;
    const resource = `${s.cfg.PUBLIC_API_URL}/v1/credits/topup?minutes=${minutes}`;
    const result = await handlePaymentHeader(s, req, reply, userId, resource);
    if (result === "replied") return reply;
    if (result === "none") return sendPaymentRequired(reply, await s.payments.paymentRequired(userId, minutes, resource));
    return { ok: true, creditMinutes: await s.ledger.balance(userId) };
  });
}
