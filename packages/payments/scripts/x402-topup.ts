// Example x402 client: buys Pawser credit minutes with USDG on Robinhood Chain.
//
//   PAWSER_API_URL=http://localhost:4000 PAWSER_API_KEY=pwsr_... \
//   PAYER_PRIVATE_KEY=0x... node packages/payments/scripts/x402-topup.ts 60
//
// Flow: POST /v1/credits/topup → 402 + PAYMENT-REQUIRED → sign → retry with
// PAYMENT-SIGNATURE → 200 + PAYMENT-RESPONSE. The payer key stays on this machine.
import { randomBytes } from "node:crypto";
import { createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const api = process.env.PAWSER_API_URL ?? "http://localhost:4000";
const apiKey = process.env.PAWSER_API_KEY;
const payerKey = process.env.PAYER_PRIVATE_KEY as Hex | undefined;
const minutes = Number(process.argv[2] ?? 60);
if (!apiKey || !payerKey) {
  console.error("Set PAWSER_API_KEY and PAYER_PRIVATE_KEY");
  process.exit(1);
}

const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");
const dec = <T>(v: string) => JSON.parse(Buffer.from(v, "base64").toString()) as T;
const url = `${api}/v1/credits/topup?minutes=${minutes}`;
const headers = { authorization: `Bearer ${apiKey}` };

const first = await fetch(url, { method: "POST", headers });
if (first.status !== 402) throw new Error(`expected 402, got ${first.status}: ${await first.text()}`);
const required = dec<{ resource: unknown; accepts: any[] }>(first.headers.get("payment-required")!);
const req = required.accepts[0];
console.log(`Paying ${req.amount} atomic units of ${req.asset} to ${req.payTo} on ${req.network} (${req.scheme})`);

const account = privateKeyToAccount(payerKey);
const chainId = Number(String(req.network).split(":")[1]);
let payload: unknown;
if (req.scheme === "exact") {
  // EIP-3009 transferWithAuthorization: gasless for the payer; the server settles it.
  const now = Math.floor(Date.now() / 1000);
  const authorization = {
    from: account.address,
    to: req.payTo,
    value: req.amount,
    // Well in the past: simulation runs against the latest block, whose timestamp can lag on an L2.
    validAfter: String(now - 600),
    validBefore: String(now + Number(req.maxTimeoutSeconds ?? 300)),
    nonce: `0x${randomBytes(32).toString("hex")}` as Hex,
  };
  const signature = await account.signTypedData({
    domain: { name: req.extra.name, version: req.extra.version, chainId, verifyingContract: req.asset },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: { ...authorization, value: BigInt(authorization.value), validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore) },
  });
  payload = { signature, authorization };
} else {
  // Fallback: send a normal ERC-20 transfer, then sign a claim binding it to the quote.
  const rpc = process.env.RPC_URL;
  if (!rpc) throw new Error("RPC_URL is required for the pawser-transfer scheme");
  const wallet = createWalletClient({ account, transport: http(rpc), chain: { id: chainId, name: "rh", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } } });
  const txHash = await wallet.writeContract({
    address: req.asset,
    abi: [{ type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "value", type: "uint256" }], outputs: [{ type: "bool" }] }],
    functionName: "transfer",
    args: [req.payTo, BigInt(req.amount)],
  });
  console.log("transfer sent:", txHash, "(waiting for confirmations…)");
  await new Promise((r) => setTimeout(r, 5000));
  const message = `Pawser payment\nquote: ${req.extra.pawserQuote}\ntx: ${txHash.toLowerCase()}`;
  payload = { txHash, signature: await account.signMessage({ message }) };
}

const paid = await fetch(url, { method: "POST", headers: { ...headers, "PAYMENT-SIGNATURE": enc({ x402Version: 2, resource: required.resource, accepted: req, payload }) } });
const settlement = paid.headers.get("payment-response");
console.log(paid.status, settlement ? dec(settlement) : "", await paid.text());
