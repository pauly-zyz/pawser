import { describe, expect, it } from "vitest";
import { Ledger, MemoryLedgerStore, billableMinutes, minutesForAmount } from "./ledger.ts";

describe("Ledger", () => {
  it("grants signup credit once", async () => {
    const l = new Ledger(new MemoryLedgerStore());
    expect(await l.grantSignup("u", 60)).toBe(true);
    expect(await l.grantSignup("u", 60)).toBe(false);
    expect(await l.balance("u")).toBe(60);
  });

  it("does not grant zero free credit", async () => {
    const l = new Ledger(new MemoryLedgerStore());
    expect(await l.grantSignup("u", 0)).toBe(false);
    expect(await l.balance("u")).toBe(0);
  });

  it("credits a payment only once", async () => {
    const l = new Ledger(new MemoryLedgerStore());
    await l.creditPayment("u", "pay1", 30);
    await l.creditPayment("u", "pay1", 30);
    expect(await l.balance("u")).toBe(30);
  });

  it("rejects non-positive or fractional payment credit", async () => {
    const l = new Ledger(new MemoryLedgerStore());
    expect(() => l.creditPayment("u", "p", 0)).toThrow();
    expect(() => l.creditPayment("u", "p", 1.5)).toThrow();
  });

  it("debits each session minute once", async () => {
    const l = new Ledger(new MemoryLedgerStore());
    await l.grantSignup("u", 10);
    for (const i of [0, 1, 1, 2, 2, 2]) await l.debitMinute("u", "s1", i);
    expect(await l.balance("u")).toBe(7);
    await l.debitMinute("u", "s2", 0);
    expect(await l.balance("u")).toBe(6);
  });

  it("keeps users separate", async () => {
    const l = new Ledger(new MemoryLedgerStore());
    await l.grantSignup("a", 5);
    await l.grantSignup("b", 7);
    await l.debitMinute("a", "s", 0);
    expect(await l.balance("a")).toBe(4);
    expect(await l.balance("b")).toBe(7);
  });
});

describe("billableMinutes", () => {
  const t0 = new Date("2026-01-01T00:00:00Z");
  const at = (ms: number) => new Date(t0.getTime() + ms);
  it("charges the first minute immediately", () => expect(billableMinutes(t0, t0)).toBe(1));
  it("charges every started minute", () => {
    expect(billableMinutes(t0, at(59_999))).toBe(1);
    expect(billableMinutes(t0, at(60_000))).toBe(2);
    expect(billableMinutes(t0, at(10 * 60_000 + 1))).toBe(11);
  });
  it("never charges before start", () => expect(billableMinutes(t0, at(-1))).toBe(0));
});

describe("minutesForAmount", () => {
  it("rounds down", () => {
    expect(minutesForAmount(1_000_000n, 10_000n)).toBe(100);
    expect(minutesForAmount(19_999n, 10_000n)).toBe(1);
  });
  it("rejects a zero price", () => expect(() => minutesForAmount(1n, 0n)).toThrow());
});
