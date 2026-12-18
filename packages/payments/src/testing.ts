import type { Address, Hash, Hex } from "viem";
import type { ChainClient, TxReceipt } from "./evm.ts";
import type { Eip3009Authorization } from "./x402.ts";

/**
 * In-memory ChainClient for tests: token balances, EIP-3009 nonce state and
 * receipts. Settlement moves balances like the real token would.
 */
export class FakeChain implements ChainClient {
  readonly chainId: number;
  domain: { name: string; version: string } | null;
  eip3009 = true;
  balances = new Map<string, bigint>();
  usedNonces = new Set<string>();
  receipts = new Map<string, TxReceipt>();
  head = 100n;
  submitted: Hash[] = [];

  constructor(chainId: number, domain: { name: string; version: string } | null = { name: "Global Dollar", version: "1" }) {
    this.chainId = chainId;
    this.domain = domain;
  }
  async supportsEip3009() {
    return this.eip3009;
  }
  async eip712Domain() {
    return this.domain;
  }
  async balanceOf(_a: Address, owner: Address) {
    return this.balances.get(owner.toLowerCase()) ?? 0n;
  }
  async authorizationUsed(_a: Address, from: Address, nonce: Hex) {
    return this.usedNonces.has(`${from.toLowerCase()}:${nonce.toLowerCase()}`);
  }
  async simulateTransferWithAuthorization(_a: Address, auth: Eip3009Authorization) {
    if (await this.authorizationUsed(_a, auth.from, auth.nonce)) throw new Error("authorization is used");
  }
  async submitTransferWithAuthorization(asset: Address, auth: Eip3009Authorization) {
    const key = `${auth.from.toLowerCase()}:${auth.nonce.toLowerCase()}`;
    if (this.usedNonces.has(key)) throw new Error("authorization is used");
    const value = BigInt(auth.value);
    const bal = this.balances.get(auth.from.toLowerCase()) ?? 0n;
    if (bal < value) throw new Error("insufficient balance");
    this.usedNonces.add(key);
    this.balances.set(auth.from.toLowerCase(), bal - value);
    this.balances.set(auth.to.toLowerCase(), (this.balances.get(auth.to.toLowerCase()) ?? 0n) + value);
    const hash = `0x${(this.submitted.length + 1).toString(16).padStart(64, "0")}` as Hash;
    this.submitted.push(hash);
    this.head += 1n;
    this.receipts.set(hash, { status: "success", blockNumber: this.head, transfers: [{ token: asset, from: auth.from, to: auth.to, value }] });
    return hash;
  }
  async waitForReceipt(hash: Hash) {
    const r = this.receipts.get(hash);
    if (!r) throw new Error("unknown tx");
    return r;
  }
  async getReceipt(hash: Hash) {
    return this.receipts.get(hash) ?? null;
  }
  async blockNumber() {
    return this.head;
  }
}
