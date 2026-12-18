import { billableMinutes, type Ledger } from "@pawser/payments";
import type { Db } from "../db.ts";
import type { EventBus } from "../events.ts";

export interface MeterOptions {
  db: Db;
  ledger: Ledger;
  events: EventBus;
  /** Pause a profile whose owner ran out of credits. */
  pauseProfile: (profileId: string, reason: string) => Promise<void>;
  log?: { error: (o: object, msg?: string) => void };
}

/**
 * Charges one credit minute per started minute of every open runtime session.
 * Paused profiles have no open session, so they are never charged. Each
 * (session, minute) debit is idempotent, so running the meter more often, or
 * on several API instances, cannot overcharge.
 */
export class Meter {
  private readonly o: MeterOptions;
  private timer?: NodeJS.Timeout;
  constructor(o: MeterOptions) {
    this.o = o;
  }

  async tick(now = new Date()): Promise<void> {
    const { db, ledger } = this.o;
    const sessions = await db.runtimeSession.findMany({ where: { endedAt: null } });
    const touched = new Set<string>();
    for (const s of sessions) {
      const due = billableMinutes(s.startedAt, now);
      for (let i = s.billedMinutes; i < due; i++) {
        await ledger.debitMinute(s.userId, s.id, i);
      }
      if (due > s.billedMinutes) {
        await db.runtimeSession.update({ where: { id: s.id }, data: { billedMinutes: due } });
        touched.add(s.userId);
      }
    }
    for (const userId of touched) {
      const balance = await ledger.balance(userId);
      this.o.events.emit({ type: "credits", userId, balance });
      if (balance <= 0) {
        const open = sessions.filter((s) => s.userId === userId);
        for (const s of open) {
          await this.o.pauseProfile(s.profileId, "credits_exhausted").catch((e) =>
            this.o.log?.error({ profileId: s.profileId, err: String(e) }, "pause on zero balance failed"),
          );
        }
      }
    }
  }

  /** Charges everything still due for one session (called when it ends). */
  async settle(sessionId: string, now = new Date()): Promise<void> {
    const s = await this.o.db.runtimeSession.findUnique({ where: { id: sessionId } });
    if (!s) return;
    const due = billableMinutes(s.startedAt, s.endedAt ?? now);
    for (let i = s.billedMinutes; i < due; i++) await this.o.ledger.debitMinute(s.userId, s.id, i);
    if (due > s.billedMinutes) await this.o.db.runtimeSession.update({ where: { id: s.id }, data: { billedMinutes: due } });
  }

  start(intervalMs = 15_000): void {
    this.timer = setInterval(() => void this.tick().catch((e) => this.o.log?.error({ err: String(e) }, "meter tick failed")), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
