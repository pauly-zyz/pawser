/**
 * Credit ledger. Credits are integer *minutes* of active browser time. The
 * ledger is append-only; every entry carries an idempotency key so retries and
 * concurrent meter ticks can never double-credit or double-debit.
 */

export type LedgerKind = "grant" | "payment" | "usage" | "adjustment";

export interface LedgerEntryInput {
  userId: string;
  kind: LedgerKind;
  deltaMinutes: number;
  idempotencyKey: string;
  memo?: string;
}

export interface LedgerStore {
  /** Inserts the entry unless its idempotency key exists. Returns true if inserted. */
  append(entry: LedgerEntryInput): Promise<boolean>;
  balance(userId: string): Promise<number>;
}

export class Ledger {
  private readonly store: LedgerStore;
  constructor(store: LedgerStore) {
    this.store = store;
  }

  balance(userId: string): Promise<number> {
    return this.store.balance(userId);
  }

  /** Free credits for a new user. Idempotent per user. */
  grantSignup(userId: string, minutes: number): Promise<boolean> {
    if (minutes <= 0) return Promise.resolve(false);
    return this.store.append({ userId, kind: "grant", deltaMinutes: minutes, idempotencyKey: `grant:signup:${userId}`, memo: "Free credits for new users" });
  }

  /** Credit a confirmed payment. Idempotent per payment id. */
  creditPayment(userId: string, paymentId: string, minutes: number): Promise<boolean> {
    if (!Number.isInteger(minutes) || minutes <= 0) throw new Error("payment must credit a positive whole number of minutes");
    return this.store.append({ userId, kind: "payment", deltaMinutes: minutes, idempotencyKey: `payment:${paymentId}`, memo: "x402 payment" });
  }

  /**
   * Debit one minute of runtime session `sessionId`. `minuteIndex` is 0 for the
   * first minute; the same (session, minute) can only ever be charged once.
   */
  debitMinute(userId: string, sessionId: string, minuteIndex: number): Promise<boolean> {
    return this.store.append({ userId, kind: "usage", deltaMinutes: -1, idempotencyKey: `usage:${sessionId}:${minuteIndex}` });
  }
}

/**
 * Number of minutes a session started at `startedAt` must have been charged
 * for at `now`: every started minute is billable, so a session is charged its
 * first minute immediately. Paused time is not part of any session.
 */
export function billableMinutes(startedAt: Date, now: Date): number {
  const ms = now.getTime() - startedAt.getTime();
  if (ms < 0) return 0;
  return Math.floor(ms / 60_000) + 1;
}

/** Whole minutes purchased by `amountAtomic` at `pricePerMinuteAtomic` (rounded down). */
export function minutesForAmount(amountAtomic: bigint, pricePerMinuteAtomic: bigint): number {
  if (pricePerMinuteAtomic <= 0n) throw new Error("price must be positive");
  return Number(amountAtomic / pricePerMinuteAtomic);
}

/** In-memory LedgerStore (tests, local experiments). */
export class MemoryLedgerStore implements LedgerStore {
  readonly entries: LedgerEntryInput[] = [];
  private readonly keys = new Set<string>();
  async append(entry: LedgerEntryInput): Promise<boolean> {
    if (this.keys.has(entry.idempotencyKey)) return false;
    this.keys.add(entry.idempotencyKey);
    this.entries.push(entry);
    return true;
  }
  async balance(userId: string): Promise<number> {
    return this.entries.filter((e) => e.userId === userId).reduce((s, e) => s + e.deltaMinutes, 0);
  }
}
