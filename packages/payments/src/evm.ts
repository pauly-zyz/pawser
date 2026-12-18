import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseEventLogs,
  parseSignature,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Eip3009Authorization } from "./x402.ts";

export const erc20Abi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "value", type: "uint256", indexed: false },
    ],
  },
  {
    type: "function",
    name: "authorizationState",
    stateMutability: "view",
    inputs: [
      { name: "authorizer", type: "address" },
      { name: "nonce", type: "bytes32" },
    ],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "transferWithAuthorization",
    stateMutability: "nonpayable",
    inputs: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
      { name: "v", type: "uint8" },
      { name: "r", type: "bytes32" },
      { name: "s", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "eip712Domain",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "fields", type: "bytes1" },
      { name: "name", type: "string" },
      { name: "version", type: "string" },
      { name: "chainId", type: "uint256" },
      { name: "verifyingContract", type: "address" },
      { name: "salt", type: "bytes32" },
      { name: "extensions", type: "uint256[]" },
    ],
  },
] as const;

export const transferWithAuthorizationTypes = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export interface TransferLog {
  token: Address;
  from: Address;
  to: Address;
  value: bigint;
}

export interface TxReceipt {
  status: "success" | "reverted";
  blockNumber: bigint;
  transfers: TransferLog[];
}

/** The chain operations payment verification needs. Mockable in tests. */
export interface ChainClient {
  readonly chainId: number;
  supportsEip3009(asset: Address): Promise<boolean>;
  eip712Domain(asset: Address): Promise<{ name: string; version: string } | null>;
  balanceOf(asset: Address, owner: Address): Promise<bigint>;
  authorizationUsed(asset: Address, from: Address, nonce: Hex): Promise<boolean>;
  /** Throws if the call would revert. */
  simulateTransferWithAuthorization(asset: Address, auth: Eip3009Authorization, signature: Hex): Promise<void>;
  submitTransferWithAuthorization(asset: Address, auth: Eip3009Authorization, signature: Hex): Promise<Hash>;
  waitForReceipt(hash: Hash, confirmations: number, timeoutMs: number): Promise<TxReceipt>;
  getReceipt(hash: Hash): Promise<TxReceipt | null>;
  blockNumber(): Promise<bigint>;
}

export interface ViemChainOptions {
  chainId: number;
  rpcUrl: string;
  /** Facilitator key: submits transferWithAuthorization and pays gas (ETH). Never the treasury key. */
  facilitatorPrivateKey?: Hex;
}

export class ViemChainClient implements ChainClient {
  readonly chainId: number;
  private readonly pub: PublicClient;
  private readonly wallet?: WalletClient;

  constructor(o: ViemChainOptions) {
    this.chainId = o.chainId;
    const chain = defineChain({
      id: o.chainId,
      name: `chain-${o.chainId}`,
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [o.rpcUrl] } },
    });
    this.pub = createPublicClient({ chain, transport: http(o.rpcUrl) });
    if (o.facilitatorPrivateKey) {
      this.wallet = createWalletClient({ chain, transport: http(o.rpcUrl), account: privateKeyToAccount(o.facilitatorPrivateKey) });
    }
  }

  async supportsEip3009(asset: Address): Promise<boolean> {
    try {
      await this.pub.readContract({
        address: asset,
        abi: erc20Abi,
        functionName: "authorizationState",
        args: ["0x0000000000000000000000000000000000000001", `0x${"00".repeat(32)}`],
      });
      return true;
    } catch {
      return false;
    }
  }

  async eip712Domain(asset: Address) {
    try {
      const d = await this.pub.readContract({ address: asset, abi: erc20Abi, functionName: "eip712Domain" });
      return { name: d[1], version: d[2] };
    } catch {
      return null;
    }
  }

  balanceOf(asset: Address, owner: Address) {
    return this.pub.readContract({ address: asset, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
  }

  authorizationUsed(asset: Address, from: Address, nonce: Hex) {
    return this.pub.readContract({ address: asset, abi: erc20Abi, functionName: "authorizationState", args: [from, nonce] });
  }

  private twaArgs(auth: Eip3009Authorization, signature: Hex) {
    const sig = parseSignature(signature);
    const v = sig.v !== undefined ? Number(sig.v) : 27 + (sig.yParity ?? 0);
    return [
      auth.from,
      auth.to,
      BigInt(auth.value),
      BigInt(auth.validAfter),
      BigInt(auth.validBefore),
      auth.nonce,
      v,
      sig.r,
      sig.s,
    ] as const;
  }

  async simulateTransferWithAuthorization(asset: Address, auth: Eip3009Authorization, signature: Hex) {
    await this.pub.simulateContract({
      address: asset,
      abi: erc20Abi,
      functionName: "transferWithAuthorization",
      args: this.twaArgs(auth, signature),
      account: this.wallet?.account ?? auth.to,
    });
  }

  async submitTransferWithAuthorization(asset: Address, auth: Eip3009Authorization, signature: Hex) {
    if (!this.wallet?.account) throw new Error("FACILITATOR_PRIVATE_KEY is not configured");
    return this.wallet.writeContract({
      address: asset,
      abi: erc20Abi,
      functionName: "transferWithAuthorization",
      args: this.twaArgs(auth, signature),
      account: this.wallet.account,
      chain: this.wallet.chain,
    });
  }

  private toReceipt(r: { status: "success" | "reverted"; blockNumber: bigint; logs: Parameters<typeof parseEventLogs>[0]["logs"] }): TxReceipt {
    const logs = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: r.logs });
    return {
      status: r.status,
      blockNumber: r.blockNumber,
      transfers: logs.map((l) => ({ token: l.address, from: l.args.from, to: l.args.to, value: l.args.value })),
    };
  }

  async waitForReceipt(hash: Hash, confirmations: number, timeoutMs: number) {
    const r = await this.pub.waitForTransactionReceipt({ hash, confirmations, timeout: timeoutMs });
    return this.toReceipt(r);
  }

  async getReceipt(hash: Hash) {
    try {
      return this.toReceipt(await this.pub.getTransactionReceipt({ hash }));
    } catch {
      return null;
    }
  }

  blockNumber() {
    return this.pub.getBlockNumber();
  }
}
