// Real-EVM test of the x402 EIP-3009 path: ViemChainClient + verify + settle
// against a local anvil node running a test USDG (EIP-3009) token.
// Run with: PAWSER_ANVIL_TESTS=1 ANVIL_BIN=/path/to/anvil pnpm test
// (anvil comes with Foundry: https://github.com/foundry-rs/foundry/releases)
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPublicClient, createWalletClient, defineChain, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ViemChainClient, transferWithAuthorizationTypes } from "../src/evm.ts";
import { settleExactEip3009, verifyExactEip3009 } from "../src/verify.ts";
import type { PaymentPayload, PaymentRequirements } from "../src/x402.ts";

const enabled = process.env.PAWSER_ANVIL_TESTS === "1";
const PORT = 18545;
const RPC = `http://127.0.0.1:${PORT}`;
const CHAIN_ID = 46630;
// Well-known anvil dev keys (public; local only).
const FACILITATOR = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;
const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const TREASURY = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as Address;

describe.skipIf(!enabled)("x402 EIP-3009 on a real EVM (anvil)", () => {
  let anvil: ChildProcess;
  let asset: Address;
  let chain: ViemChainClient;

  beforeAll(async () => {
    anvil = spawn(process.env.ANVIL_BIN ?? "anvil", ["--chain-id", String(CHAIN_ID), "--port", String(PORT), "--silent"], { stdio: "ignore" });
    const evm = defineChain({ id: CHAIN_ID, name: "anvil", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
    const pub = createPublicClient({ chain: evm, transport: http() });
    for (let i = 0; i < 50; i++) {
      try {
        await pub.getBlockNumber();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    const { abi, bytecode } = JSON.parse(readFileSync(new URL("./fixtures/TestUSD.json", import.meta.url), "utf8"));
    const w = createWalletClient({ chain: evm, transport: http(), account: privateKeyToAccount(FACILITATOR) });
    const { contractAddress } = await pub.waitForTransactionReceipt({ hash: await w.deployContract({ abi, bytecode }) });
    asset = contractAddress!;
    await pub.waitForTransactionReceipt({ hash: await w.writeContract({ address: asset, abi, functionName: "mint", args: [payer.address, 1_000_000n] }) });
    chain = new ViemChainClient({ chainId: CHAIN_ID, rpcUrl: RPC, facilitatorPrivateKey: FACILITATOR });
  });

  afterAll(() => anvil?.kill());

  async function payment(amount = "60000"): Promise<{ p: PaymentPayload; req: PaymentRequirements }> {
    const req: PaymentRequirements = { scheme: "exact", network: `eip155:${CHAIN_ID}`, amount, asset, payTo: TREASURY, maxTimeoutSeconds: 300, extra: { name: "Global Dollar", version: "1" } };
    const now = Math.floor(Date.now() / 1000);
    const authorization = { from: payer.address, to: TREASURY, value: amount, validAfter: String(now - 600), validBefore: String(now + 300), nonce: `0x${randomBytes(32).toString("hex")}` as Hex };
    const signature = await payer.signTypedData({
      domain: { name: "Global Dollar", version: "1", chainId: CHAIN_ID, verifyingContract: asset },
      types: transferWithAuthorizationTypes,
      primaryType: "TransferWithAuthorization",
      message: { ...authorization, value: BigInt(amount), validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore) },
    });
    return { p: { x402Version: 2, accepted: req, payload: { signature, authorization } }, req };
  }

  it("detects EIP-3009 support and the EIP-712 domain", async () => {
    expect(await chain.supportsEip3009(asset)).toBe(true);
    expect(await chain.eip712Domain(asset)).toEqual({ name: "Global Dollar", version: "1" });
  });

  it("verifies, settles on chain, and rejects the replay", async () => {
    const { p, req } = await payment();
    const domain = { name: "Global Dollar", version: "1" };
    expect(await verifyExactEip3009(p, req, { chain, tokenDomain: domain })).toMatchObject({ ok: true });
    const settled = await settleExactEip3009(p, req, { chain, confirmations: 1, timeoutMs: 30_000 });
    expect(settled.ok).toBe(true);
    expect(await chain.balanceOf(asset, TREASURY)).toBe(60000n);
    // Same signed authorization again: the on-chain nonce is spent.
    expect(await verifyExactEip3009(p, req, { chain, tokenDomain: domain })).toMatchObject({ ok: false, reason: "nonce_already_used" });
    const again = await settleExactEip3009(p, req, { chain, confirmations: 1, timeoutMs: 30_000 });
    expect(again.ok).toBe(false);
    expect(await chain.balanceOf(asset, TREASURY)).toBe(60000n);
  });

  it("rejects a payment larger than the payer's balance", async () => {
    const { p, req } = await payment("5000000");
    expect(await verifyExactEip3009(p, req, { chain, tokenDomain: { name: "Global Dollar", version: "1" } })).toMatchObject({ ok: false, reason: "insufficient_funds" });
  });
});
