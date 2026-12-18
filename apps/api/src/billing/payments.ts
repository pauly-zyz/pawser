import { randomBytes } from "node:crypto";
type Address = `0x${string}`;
import {
  SCHEME_EXACT,
  SCHEME_TRANSFER,
  X402_VERSION,
  caip2,
  decodeHeader,
  settleExactEip3009,
  verifyExactEip3009,
  verifyTransferProof,
  type ChainClient,
  type Ledger,
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirements,
  type SettlementResponse,
} from "@pawser/payments";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import type { EventBus } from "../events.ts";

export type PaymentOutcome =
  | { ok: true; minutes: number; balance: number; settlement: SettlementResponse }
  | { ok: false; reason: string; settlement: SettlementResponse };

interface TokenInfo {
  scheme: typeof SCHEME_EXACT | typeof SCHEME_TRANSFER;
  domain?: { name: string; version: string };
}

/**
 * x402 payments for credit minutes, paid in USDG on Robinhood Chain.
 *
 * Replay protection, in layers:
 *   1. every requirement carries a single-use quote (extra.pawserQuote), claimed atomically
 *   2. Payment.paymentNonce is unique ("<payer>:<eip3009 nonce>" / "tx:<hash>")
 *   3. Payment.txHash is unique
 *   4. on chain, an EIP-3009 authorization nonce can be used only once
 */
export class PaymentService {
  private readonly db: Db;
  private readonly ledger: Ledger;
  private readonly events: EventBus;
  private readonly cfg: Config;
  private readonly chain: ChainClient | null;
  private token?: Promise<TokenInfo>;

  constructor(o: { db: Db; ledger: Ledger; events: EventBus; cfg: Config; chain: ChainClient | null }) {
    this.db = o.db;
    this.ledger = o.ledger;
    this.events = o.events;
    this.cfg = o.cfg;
    this.chain = o.chain;
  }

  get enabled(): boolean {
    return !!(this.chain && this.cfg.USDG_ADDRESS && this.cfg.TREASURY_ADDRESS);
  }

  get network(): string {
    return caip2(this.cfg.CHAIN_ID ?? 0);
  }

  /** Detects (once) whether USDG supports EIP-3009 and reads its EIP-712 domain. */
  tokenInfo(): Promise<TokenInfo> {
    this.token ??= (async () => {
      const asset = this.cfg.USDG_ADDRESS as Address;
      const override =
        this.cfg.USDG_EIP712_NAME && this.cfg.USDG_EIP712_VERSION
          ? { name: this.cfg.USDG_EIP712_NAME, version: this.cfg.USDG_EIP712_VERSION }
          : undefined;
      if (this.cfg.PAYMENT_SCHEME === SCHEME_TRANSFER) return { scheme: SCHEME_TRANSFER };
      const supports = await this.chain!.supportsEip3009(asset);
      const domain = override ?? (await this.chain!.eip712Domain(asset)) ?? undefined;
      if (supports && domain) return { scheme: SCHEME_EXACT, domain };
      if (this.cfg.PAYMENT_SCHEME === SCHEME_EXACT) {
        throw new Error("PAYMENT_SCHEME=exact but the token lacks EIP-3009 or its EIP-712 domain (set USDG_EIP712_NAME/VERSION)");
      }
      return { scheme: SCHEME_TRANSFER };
    })();
    this.token.catch(() => (this.token = undefined));
    return this.token;
  }

  pricing() {
    return {
      enabled: this.enabled,
      network: this.enabled ? this.network : null,
      asset: this.cfg.USDG_ADDRESS ?? null,
      payTo: this.cfg.TREASURY_ADDRESS ?? null,
      pricePerMinuteAtomic: this.cfg.PRICE_PER_MINUTE_ATOMIC.toString(),
      decimals: 6,
      topupMinutes: this.cfg.TOPUP_MINUTES,
    };
  }

  /** Creates a single-use quote and returns the x402 PaymentRequired body. */
  async paymentRequired(userId: string, minutes: number, resourceUrl: string, error = "Payment required"): Promise<PaymentRequired> {
    if (!this.enabled) throw new Error("payments are not configured");
    const info = await this.tokenInfo();
    const nonce = randomBytes(16).toString("hex");
    const amount = this.cfg.PRICE_PER_MINUTE_ATOMIC * BigInt(minutes);
    await this.db.paymentQuote.create({
      data: {
        userId,
        nonce,
        amountAtomic: amount.toString(),
        minutes,
        payTo: this.cfg.TREASURY_ADDRESS!,
        asset: this.cfg.USDG_ADDRESS!,
        chainId: this.cfg.CHAIN_ID!,
        expiresAt: new Date(Date.now() + this.cfg.QUOTE_TTL_SECONDS * 1000),
      },
    });
    return {
      x402Version: X402_VERSION,
      error,
      resource: { url: resourceUrl, description: `${minutes} Pawser browser credit minutes`, mimeType: "application/json" },
      accepts: [this.requirementFor(info, { nonce, amount: amount.toString(), minutes })],
    };
  }

  private requirementFor(info: TokenInfo, q: { nonce: string; amount: string; minutes: number }): PaymentRequirements {
    return {
      scheme: info.scheme,
      network: this.network,
      amount: q.amount,
      asset: this.cfg.USDG_ADDRESS as Address,
      payTo: this.cfg.TREASURY_ADDRESS as Address,
      maxTimeoutSeconds: this.cfg.QUOTE_TTL_SECONDS,
      extra: {
        ...(info.scheme === SCHEME_EXACT ? { assetTransferMethod: "eip3009", name: info.domain!.name, version: info.domain!.version } : {}),
        pawserQuote: q.nonce,
        minutes: q.minutes,
      },
    };
  }

  /** Verifies and settles a PAYMENT-SIGNATURE / X-PAYMENT header, then credits the ledger. */
  async process(userId: string, header: string): Promise<PaymentOutcome> {
    const fail = (reason: string, transaction = "", payer?: string): PaymentOutcome => ({
      ok: false,
      reason,
      settlement: { success: false, errorReason: reason, transaction, network: this.network, payer },
    });
    if (!this.enabled) return fail("payments_disabled");
    const payment = decodeHeader<PaymentPayload>(header);
    if (!payment || typeof payment !== "object" || !payment.accepted) return fail("invalid_payload");
    if (payment.x402Version !== 1 && payment.x402Version !== 2) return fail("invalid_x402_version");

    const quoteNonce = String(payment.accepted.extra?.pawserQuote ?? "");
    const quote = await this.db.paymentQuote.findUnique({ where: { nonce: quoteNonce } });
    if (!quote || quote.userId !== userId) return fail("invalid_quote");
    if (quote.consumedAt) return fail("quote_already_used");
    if (quote.expiresAt < new Date()) return fail("quote_expired");

    const info = await this.tokenInfo();
    const req = this.requirementFor(info, { nonce: quote.nonce, amount: quote.amountAtomic, minutes: quote.minutes });
    // Claim the quote first so concurrent retries of the same payment cannot both proceed.
    const claimed = await this.db.paymentQuote.updateMany({ where: { id: quote.id, consumedAt: null }, data: { consumedAt: new Date() } });
    if (claimed.count !== 1) return fail("quote_already_used");
    const release = () => this.db.paymentQuote.update({ where: { id: quote.id }, data: { consumedAt: null } });

    try {
      let payer: string;
      let txHash: string;
      let replayKey: string;
      if (req.scheme === SCHEME_EXACT) {
        const v = await verifyExactEip3009(payment, req, { chain: this.chain!, tokenDomain: info.domain });
        if (!v.ok) {
          await release();
          return fail(v.reason);
        }
        const auth = (payment.payload as { authorization: { from: string; nonce: string } }).authorization;
        replayKey = `${auth.from.toLowerCase()}:${auth.nonce.toLowerCase()}`;
        if (await this.db.payment.findUnique({ where: { paymentNonce: replayKey } })) return fail("nonce_already_used");
        const settled = await settleExactEip3009(payment, req, {
          chain: this.chain!,
          confirmations: this.cfg.MIN_CONFIRMATIONS,
          timeoutMs: 120_000,
        });
        if (!settled.ok) {
          // Funds did not move (or we cannot tell yet): the quote stays claimed only if a tx exists.
          if (!settled.txHash) await release();
          return fail(settled.reason, settled.txHash ?? "", v.payer);
        }
        payer = v.payer;
        txHash = settled.txHash;
      } else {
        const v = await verifyTransferProof(payment, req, quote.nonce, { chain: this.chain!, minConfirmations: this.cfg.MIN_CONFIRMATIONS });
        if (!v.ok) {
          await release();
          return fail(v.reason);
        }
        payer = v.payer;
        txHash = v.txHash!;
        replayKey = `tx:${txHash.toLowerCase()}`;
      }

      // Unique constraints on txHash and paymentNonce make a replay fail here even under races.
      let paymentRow;
      try {
        paymentRow = await this.db.payment.create({
          data: {
            userId,
            quoteId: quote.id,
            scheme: req.scheme,
            chainId: quote.chainId,
            txHash: txHash.toLowerCase(),
            paymentNonce: replayKey,
            payer: payer.toLowerCase(),
            amountAtomic: quote.amountAtomic,
            minutes: quote.minutes,
            status: "confirmed",
            confirmedAt: new Date(),
          },
        });
      } catch {
        return fail("payment_already_used", txHash, payer);
      }
      await this.ledger.creditPayment(userId, paymentRow.id, quote.minutes);
      const balance = await this.ledger.balance(userId);
      this.events.emit({ type: "credits", userId, balance });
      return {
        ok: true,
        minutes: quote.minutes,
        balance,
        settlement: { success: true, transaction: txHash, network: this.network, payer },
      };
    } catch (e) {
      await release().catch(() => undefined);
      return fail(`verification_error: ${(e as Error).message.slice(0, 120)}`);
    }
  }
}
