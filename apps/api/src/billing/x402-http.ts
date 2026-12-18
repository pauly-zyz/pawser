import type { FastifyReply, FastifyRequest } from "fastify";
import { encodeHeader, type PaymentRequired } from "@pawser/payments";
import type { Services } from "../services.ts";

/** Payment header sent by the client: v2 PAYMENT-SIGNATURE, or legacy v1 X-PAYMENT. */
export function paymentHeader(req: FastifyRequest): string | undefined {
  const v = req.headers["payment-signature"] ?? req.headers["x-payment"];
  return Array.isArray(v) ? v[0] : v;
}

/** Sends an HTTP 402 with the x402 PaymentRequired object in the header (v2) and body (v1 clients). */
export function sendPaymentRequired(reply: FastifyReply, body: PaymentRequired, settlementHeader?: string) {
  reply.code(402).header("PAYMENT-REQUIRED", encodeHeader(body)).header("content-type", "application/json");
  if (settlementHeader) reply.header("PAYMENT-RESPONSE", settlementHeader).header("X-PAYMENT-RESPONSE", settlementHeader);
  return reply.send(body);
}

/**
 * Handles a payment header if present. Returns:
 *  - "none"     no header was sent
 *  - "paid"     payment settled and credited (PAYMENT-RESPONSE header set)
 *  - "replied"  payment failed; a 402 was sent
 */
export async function handlePaymentHeader(
  s: Services,
  req: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  resourceUrl: string,
): Promise<"none" | "paid" | "replied"> {
  const header = paymentHeader(req);
  if (!header) return "none";
  const outcome = await s.payments.process(userId, header);
  const encoded = encodeHeader(outcome.settlement);
  if (outcome.ok) {
    reply.header("PAYMENT-RESPONSE", encoded).header("X-PAYMENT-RESPONSE", encoded);
    return "paid";
  }
  const body = await s.payments.paymentRequired(userId, s.cfg.TOPUP_MINUTES, resourceUrl, `Payment rejected: ${outcome.reason}`);
  await sendPaymentRequired(reply, body, encoded);
  return "replied";
}
