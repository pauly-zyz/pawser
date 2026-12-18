import { describe, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Address, Hash, Hex } from "viem";
import { transferWithAuthorizationTypes, type ChainClient } from "./evm.ts";
import { FakeChain as BaseFakeChain } from "./testing.ts";
import { settleExactEip3009, verifyExactEip3009, verifyTransferProof } from "./verify.ts";
import { SCHEME_EXACT, SCHEME_TRANSFER, transferProofMessage, type PaymentPayload, type PaymentRequirements } from "./x402.ts";

const CHAIN_ID = 46630;
const ASSET = "0x00000000000000000000000000000000000000a5" as Address;
const PAY_TO = "0x00000000000000000000000000000000000000b0" as Address;
const DOMAIN = { name: "Global Dollar", version: "1" };
const NOW = 1_800_000_000;

const payer = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey());

class FakeChain extends BaseFakeChain {
  constructor() {
    super(CHAIN_ID, DOMAIN);
    this.balances.set(payer.address.toLowerCase(), 10_000_000n);
  }
}

const req = (scheme = SCHEME_EXACT): PaymentRequirements => ({
  scheme,
  network: `eip155:${CHAIN_ID}`,
  amount: "60000",
  asset: ASSET,
  payTo: PAY_TO,
  maxTimeoutSeconds: 300,
  extra: { name: DOMAIN.name, version: DOMAIN.version, pawserQuote: "q1" },
});

async function signedPayment(over: Partial<{ to: Address; value: string; validAfter: string; validBefore: string; signer: typeof payer }> = {}) {
  const signer = over.signer ?? payer;
  const authorization = {
    from: payer.address,
    to: over.to ?? PAY_TO,
    value: over.value ?? "60000",
    validAfter: over.validAfter ?? String(NOW - 10),
    validBefore: over.validBefore ?? String(NOW + 300),
    nonce: `0x${"ab".repeat(32)}` as Hex,
  };
  const signature = await signer.signTypedData({
    domain: { ...DOMAIN, chainId: CHAIN_ID, verifyingContract: ASSET },
    types: transferWithAuthorizationTypes,
    primaryType: "TransferWithAuthorization",
    message: {
      ...authorization,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
    },
  });
  return { x402Version: 2, accepted: req(), payload: { signature, authorization } } satisfies PaymentPayload;
}

describe("verifyExactEip3009", () => {
  const opts = (chain: ChainClient) => ({ chain, tokenDomain: DOMAIN, now: NOW });

  it("accepts a valid authorization", async () => {
    const r = await verifyExactEip3009(await signedPayment(), req(), opts(new FakeChain()));
    expect(r).toMatchObject({ ok: true, payer: payer.address, amount: 60000n });
  });

  it("rejects a signature from someone else", async () => {
    const r = await verifyExactEip3009(await signedPayment({ signer: stranger }), req(), opts(new FakeChain()));
    expect(r).toMatchObject({ ok: false, reason: "invalid_exact_evm_payload_signature" });
  });

  it("rejects a wrong recipient", async () => {
    const r = await verifyExactEip3009(await signedPayment({ to: stranger.address }), req(), opts(new FakeChain()));
    expect(r).toMatchObject({ ok: false, reason: "invalid_exact_evm_payload_recipient_mismatch" });
  });

  it("rejects an amount that does not match exactly", async () => {
    const r = await verifyExactEip3009(await signedPayment({ value: "1" }), req(), opts(new FakeChain()));
    expect(r).toMatchObject({ ok: false, reason: "invalid_exact_evm_payload_authorization_value_mismatch" });
  });

  it("rejects when the client tampers with the echoed requirement", async () => {
    const p = await signedPayment();
    p.accepted = { ...p.accepted, amount: "1" };
    expect(await verifyExactEip3009(p, req(), opts(new FakeChain()))).toMatchObject({ ok: false });
  });

  it("enforces the validity window", async () => {
    const early = await signedPayment({ validAfter: String(NOW + 60) });
    expect(await verifyExactEip3009(early, req(), opts(new FakeChain()))).toMatchObject({ reason: "invalid_exact_evm_payload_authorization_valid_after" });
    const late = await signedPayment({ validBefore: String(NOW - 1) });
    expect(await verifyExactEip3009(late, req(), opts(new FakeChain()))).toMatchObject({ reason: "invalid_exact_evm_payload_authorization_valid_before" });
  });

  it("rejects insufficient balance", async () => {
    const chain = new FakeChain();
    chain.balances.clear();
    expect(await verifyExactEip3009(await signedPayment(), req(), opts(chain))).toMatchObject({ reason: "insufficient_funds" });
  });

  it("rejects a replayed authorization after settlement", async () => {
    const chain = new FakeChain();
    const p = await signedPayment();
    expect((await verifyExactEip3009(p, req(), opts(chain))).ok).toBe(true);
    const settled = await settleExactEip3009(p, req(), { chain, confirmations: 1, timeoutMs: 1000 });
    expect(settled.ok).toBe(true);
    expect(await verifyExactEip3009(p, req(), opts(chain))).toMatchObject({ ok: false, reason: "nonce_already_used" });
  });
});

describe("verifyTransferProof (fallback scheme)", () => {
  async function setup(confirmations = 3n) {
    const chain = new FakeChain();
    const txHash = `0x${"cd".repeat(32)}` as Hash;
    chain.receipts.set(txHash, {
      status: "success",
      blockNumber: chain.head - confirmations + 1n,
      transfers: [{ token: ASSET, from: payer.address, to: PAY_TO, value: 60000n }],
    });
    return { chain, txHash };
  }
  const payment = async (txHash: Hash, signer = payer, quote = "q1"): Promise<PaymentPayload> => ({
    x402Version: 2,
    accepted: req(SCHEME_TRANSFER),
    payload: { txHash, signature: await signer.signMessage({ message: transferProofMessage(quote, txHash) }) },
  });

  it("accepts a confirmed transfer claimed by the payer", async () => {
    const { chain, txHash } = await setup();
    const r = await verifyTransferProof(await payment(txHash), req(SCHEME_TRANSFER), "q1", { chain, minConfirmations: 2 });
    expect(r).toMatchObject({ ok: true, payer: payer.address, txHash });
  });

  it("refuses a claim signed by someone who only saw the transfer", async () => {
    const { chain, txHash } = await setup();
    const r = await verifyTransferProof(await payment(txHash, stranger), req(SCHEME_TRANSFER), "q1", { chain, minConfirmations: 2 });
    expect(r).toMatchObject({ ok: false, reason: "invalid_payload_signature" });
  });

  it("refuses a proof bound to another quote", async () => {
    const { chain, txHash } = await setup();
    const r = await verifyTransferProof(await payment(txHash, payer, "other"), req(SCHEME_TRANSFER), "q1", { chain, minConfirmations: 2 });
    expect(r).toMatchObject({ ok: false });
  });

  it("waits for enough confirmations", async () => {
    const { chain, txHash } = await setup(1n);
    const r = await verifyTransferProof(await payment(txHash), req(SCHEME_TRANSFER), "q1", { chain, minConfirmations: 3 });
    expect(r).toMatchObject({ ok: false, reason: "insufficient_confirmations", retryable: true });
  });

  it("refuses an unknown transaction", async () => {
    const { chain } = await setup();
    const r = await verifyTransferProof(await payment(`0x${"ee".repeat(32)}`), req(SCHEME_TRANSFER), "q1", { chain, minConfirmations: 1 });
    expect(r).toMatchObject({ ok: false, reason: "transaction_not_found" });
  });
});
