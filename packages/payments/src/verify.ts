import { getAddress, isAddress, isHex, verifyMessage, verifyTypedData, type Address, type Hash, type Hex } from "viem";
import { transferWithAuthorizationTypes, type ChainClient } from "./evm.ts";
import {
  SCHEME_EXACT,
  SCHEME_TRANSFER,
  transferProofMessage,
  type Eip3009Payload,
  type PaymentPayload,
  type PaymentRequirements,
  type TransferProofPayload,
} from "./x402.ts";

export type VerifyResult =
  | { ok: true; payer: Address; amount: bigint; scheme: string }
  | { ok: false; reason: string; retryable?: boolean };

export interface VerifyOptions {
  chain: ChainClient;
  /** EIP-712 domain of the token (name/version), from PaymentRequirements.extra or the contract. */
  tokenDomain?: { name: string; version: string };
  /** Seconds since epoch; injectable for tests. */
  now?: number;
}

const sameAddr = (a: string, b: string) => isAddress(a) && isAddress(b) && getAddress(a) === getAddress(b);

/** Checks that the client's `accepted` echoes what we offered (scheme, network, asset, payTo, amount). */
export function matchesRequirement(accepted: PaymentRequirements | undefined, req: PaymentRequirements): string | null {
  if (!accepted) return "invalid_payload";
  if (accepted.scheme !== req.scheme) return "unsupported_scheme";
  if (accepted.network !== req.network) return "invalid_network";
  if (!sameAddr(accepted.asset, req.asset)) return "invalid_asset";
  if (!sameAddr(accepted.payTo, req.payTo)) return "invalid_exact_evm_payload_recipient_mismatch";
  if (String(accepted.amount) !== String(req.amount)) return "invalid_exact_evm_payload_authorization_value_mismatch";
  return null;
}

function isEip3009(p: unknown): p is Eip3009Payload {
  const x = p as Eip3009Payload;
  const a = x?.authorization;
  return (
    !!a &&
    isHex(x.signature) &&
    isAddress(a.from) &&
    isAddress(a.to) &&
    /^\d+$/.test(String(a.value)) &&
    /^\d+$/.test(String(a.validAfter)) &&
    /^\d+$/.test(String(a.validBefore)) &&
    /^0x[0-9a-fA-F]{64}$/.test(a.nonce)
  );
}

/**
 * Verifies an x402 `exact` / EIP-3009 payment (spec "Phase 2: Verification"):
 * signature, recipient, exact amount, validity window, unused nonce, balance,
 * and a simulation of transferWithAuthorization.
 */
export async function verifyExactEip3009(payment: PaymentPayload, req: PaymentRequirements, o: VerifyOptions): Promise<VerifyResult> {
  const mismatch = matchesRequirement(payment.accepted, req);
  if (mismatch) return { ok: false, reason: mismatch };
  if (!isEip3009(payment.payload)) return { ok: false, reason: "invalid_exact_evm_payload" };
  const { authorization: auth, signature } = payment.payload;
  if (!o.tokenDomain) return { ok: false, reason: "unsupported_scheme" };

  if (!sameAddr(auth.to, req.payTo)) return { ok: false, reason: "invalid_exact_evm_payload_recipient_mismatch" };
  if (BigInt(auth.value) !== BigInt(req.amount)) return { ok: false, reason: "invalid_exact_evm_payload_authorization_value_mismatch" };

  const now = o.now ?? Math.floor(Date.now() / 1000);
  if (BigInt(auth.validAfter) > BigInt(now)) return { ok: false, reason: "invalid_exact_evm_payload_authorization_valid_after" };
  // Leave a few seconds for the settlement transaction to land.
  if (BigInt(auth.validBefore) <= BigInt(now + 6)) return { ok: false, reason: "invalid_exact_evm_payload_authorization_valid_before" };

  let validSig = false;
  try {
    validSig = await verifyTypedData({
      address: getAddress(auth.from),
      domain: { name: o.tokenDomain.name, version: o.tokenDomain.version, chainId: o.chain.chainId, verifyingContract: getAddress(req.asset) },
      types: transferWithAuthorizationTypes,
      primaryType: "TransferWithAuthorization",
      message: {
        from: getAddress(auth.from),
        to: getAddress(auth.to),
        value: BigInt(auth.value),
        validAfter: BigInt(auth.validAfter),
        validBefore: BigInt(auth.validBefore),
        nonce: auth.nonce,
      },
      signature,
    });
  } catch {
    validSig = false;
  }
  if (!validSig) return { ok: false, reason: "invalid_exact_evm_payload_signature" };

  if (await o.chain.authorizationUsed(req.asset, auth.from, auth.nonce)) return { ok: false, reason: "nonce_already_used" };
  if ((await o.chain.balanceOf(req.asset, auth.from)) < BigInt(auth.value)) return { ok: false, reason: "insufficient_funds" };
  try {
    await o.chain.simulateTransferWithAuthorization(req.asset, auth, signature);
  } catch {
    return { ok: false, reason: "invalid_transaction_state" };
  }
  return { ok: true, payer: getAddress(auth.from), amount: BigInt(auth.value), scheme: SCHEME_EXACT };
}

/**
 * Settles a verified EIP-3009 payment: submits transferWithAuthorization, waits
 * for `confirmations`, and checks the receipt really moved the funds to payTo.
 */
export async function settleExactEip3009(
  payment: PaymentPayload,
  req: PaymentRequirements,
  o: { chain: ChainClient; confirmations: number; timeoutMs: number },
): Promise<{ ok: true; txHash: Hash } | { ok: false; reason: string; txHash?: Hash }> {
  const { authorization: auth, signature } = payment.payload as Eip3009Payload;
  let hash: Hash;
  try {
    hash = await o.chain.submitTransferWithAuthorization(req.asset, auth, signature);
  } catch {
    return { ok: false, reason: "settlement_failed" };
  }
  try {
    const r = await o.chain.waitForReceipt(hash, o.confirmations, o.timeoutMs);
    if (r.status !== "success") return { ok: false, reason: "settlement_failed", txHash: hash };
    const paid = r.transfers.some(
      (t) => sameAddr(t.token, req.asset) && sameAddr(t.from, auth.from) && sameAddr(t.to, req.payTo) && t.value >= BigInt(req.amount),
    );
    return paid ? { ok: true, txHash: hash } : { ok: false, reason: "settlement_failed", txHash: hash };
  } catch {
    return { ok: false, reason: "settlement_pending", txHash: hash };
  }
}

/**
 * Verifies the fallback scheme: the payer made a plain ERC-20 transfer to payTo
 * and signs (personal_sign) a message binding the quote nonce to the tx hash,
 * so nobody else can claim a transfer they merely observed on chain.
 */
export async function verifyTransferProof(
  payment: PaymentPayload,
  req: PaymentRequirements,
  quoteNonce: string,
  o: { chain: ChainClient; minConfirmations: number },
): Promise<VerifyResult & { txHash?: Hash }> {
  const mismatch = matchesRequirement(payment.accepted, req);
  if (mismatch) return { ok: false, reason: mismatch };
  const p = payment.payload as TransferProofPayload;
  if (!/^0x[0-9a-fA-F]{64}$/.test(p?.txHash ?? "") || !isHex(p?.signature)) return { ok: false, reason: "invalid_payload" };

  const receipt = await o.chain.getReceipt(p.txHash);
  if (!receipt) return { ok: false, reason: "transaction_not_found", retryable: true };
  if (receipt.status !== "success") return { ok: false, reason: "transaction_reverted" };
  const head = await o.chain.blockNumber();
  const confirmations = head - receipt.blockNumber + 1n;
  if (confirmations < BigInt(o.minConfirmations)) return { ok: false, reason: "insufficient_confirmations", retryable: true };

  const transfer = receipt.transfers.find((t) => sameAddr(t.token, req.asset) && sameAddr(t.to, req.payTo) && t.value >= BigInt(req.amount));
  if (!transfer) return { ok: false, reason: "invalid_exact_evm_payload_recipient_mismatch" };

  let validSig = false;
  try {
    validSig = await verifyMessage({ address: transfer.from, message: transferProofMessage(quoteNonce, p.txHash), signature: p.signature as Hex });
  } catch {
    validSig = false;
  }
  if (!validSig) return { ok: false, reason: "invalid_payload_signature" };
  return { ok: true, payer: getAddress(transfer.from), amount: transfer.value, scheme: SCHEME_TRANSFER, txHash: p.txHash };
}
