/**
 * x402 v2 wire types (HTTP transport) — https://github.com/coinbase/x402 specs.
 *   402 response:   PAYMENT-REQUIRED header = base64(JSON PaymentRequired)
 *   client retry:   PAYMENT-SIGNATURE header = base64(JSON PaymentPayload)
 *   success:        PAYMENT-RESPONSE header = base64(JSON SettlementResponse)
 * The legacy v1 header names (X-PAYMENT / X-PAYMENT-RESPONSE) are accepted too.
 */

export const X402_VERSION = 2;

export interface ResourceInfo {
  url: string;
  description?: string;
  mimeType?: string;
}

export interface PaymentRequirements {
  scheme: string;
  /** CAIP-2 network id, e.g. "eip155:46630". */
  network: string;
  /** Atomic token units, decimal string. */
  amount: string;
  asset: `0x${string}`;
  payTo: `0x${string}`;
  maxTimeoutSeconds: number;
  extra?: Record<string, unknown>;
}

export interface PaymentRequired {
  x402Version: number;
  error?: string;
  resource: ResourceInfo;
  accepts: PaymentRequirements[];
}

export interface Eip3009Authorization {
  from: `0x${string}`;
  to: `0x${string}`;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: `0x${string}`;
}

export interface Eip3009Payload {
  signature: `0x${string}`;
  authorization: Eip3009Authorization;
}

/** Pawser fallback scheme payload (tokens without EIP-3009): a signed proof of a plain ERC-20 transfer. */
export interface TransferProofPayload {
  txHash: `0x${string}`;
  /** personal_sign by the payer over transferProofMessage(quoteNonce, txHash). */
  signature: `0x${string}`;
}

export interface PaymentPayload {
  x402Version: number;
  resource?: ResourceInfo;
  accepted: PaymentRequirements;
  payload: Eip3009Payload | TransferProofPayload | Record<string, unknown>;
}

export interface SettlementResponse {
  success: boolean;
  transaction: string;
  network: string;
  payer?: string;
  errorReason?: string;
}

/** Scheme ids offered by Pawser. */
export const SCHEME_EXACT = "exact";
export const SCHEME_TRANSFER = "pawser-transfer";

export const encodeHeader = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");

export function decodeHeader<T>(v: string): T | null {
  try {
    return JSON.parse(Buffer.from(v, "base64").toString("utf8")) as T;
  } catch {
    return null;
  }
}

/** The exact message a payer signs to claim a transfer for a quote (fallback scheme). */
export function transferProofMessage(quoteNonce: string, txHash: string): string {
  return `Pawser payment\nquote: ${quoteNonce}\ntx: ${txHash.toLowerCase()}`;
}

export const caip2 = (chainId: number) => `eip155:${chainId}`;
