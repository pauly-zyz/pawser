import type { Ledger } from "@pawser/payments";
import type { Runtime } from "@pawser/runtime";
import type { Meter } from "./billing/meter.ts";
import type { PaymentService } from "./billing/payments.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import type { EventBus } from "./events.ts";
import type { Mailer } from "./mailer.ts";
import type { ProfileManager } from "./profiles/manager.ts";
import type { ObjectStore } from "./storage/s3.ts";

/** Everything route handlers need, created once in main.ts (or a test). */
export interface Services {
  cfg: Config;
  db: Db;
  runtime: Runtime;
  store: ObjectStore;
  events: EventBus;
  manager: ProfileManager;
  ledger: Ledger;
  meter: Meter;
  mailer: Mailer;
  payments: PaymentService;
  masterKey: Buffer;
  ticketKey: Buffer;
}
