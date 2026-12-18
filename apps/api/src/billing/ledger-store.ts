import type { LedgerEntryInput, LedgerStore } from "@pawser/payments";
import type { Db } from "../db.ts";

export class PrismaLedgerStore implements LedgerStore {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async append(entry: LedgerEntryInput): Promise<boolean> {
    // ON CONFLICT DO NOTHING on the idempotency key: safe under concurrency.
    const n = await this.db.$executeRaw`
      INSERT INTO "CreditLedgerEntry" ("id", "userId", "kind", "deltaMinutes", "idempotencyKey", "memo", "createdAt")
      VALUES (${crypto.randomUUID()}, ${entry.userId}, ${entry.kind}::"LedgerKind", ${entry.deltaMinutes},
              ${entry.idempotencyKey}, ${entry.memo ?? null}, now())
      ON CONFLICT ("idempotencyKey") DO NOTHING`;
    return n === 1;
  }

  async balance(userId: string): Promise<number> {
    const r = await this.db.creditLedgerEntry.aggregate({ where: { userId }, _sum: { deltaMinutes: true } });
    return r._sum.deltaMinutes ?? 0;
  }
}
