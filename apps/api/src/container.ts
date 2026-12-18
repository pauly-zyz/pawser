import { Ledger, ViemChainClient } from "@pawser/payments";
import type { Runtime } from "@pawser/runtime";
import { PrismaLedgerStore } from "./billing/ledger-store.ts";
import { Meter } from "./billing/meter.ts";
import { PaymentService } from "./billing/payments.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { EventBus } from "./events.ts";
import { createMailer, type Mailer } from "./mailer.ts";
import { ProfileManager } from "./profiles/manager.ts";
import { resourceLimits } from "./runtime.ts";
import type { Services } from "./services.ts";
import { parseMasterKey } from "./storage/crypto.ts";
import { S3Store, type ObjectStore } from "./storage/s3.ts";
import { ticketKey } from "./auth/tokens.ts";
import type { ChainClient } from "@pawser/payments";

export interface ContainerOverrides {
  store?: ObjectStore;
  mailer?: Mailer;
  chain?: ChainClient | null;
  log?: { info: (o: object, msg?: string) => void; error: (o: object, msg?: string) => void };
}

/** Wires all services together. Tests pass overrides (memory store, fake chain, captured mail). */
export function createServices(cfg: Config, db: Db, runtime: Runtime, o: ContainerOverrides = {}): Services {
  const masterKey = parseMasterKey(cfg.MASTER_KEY);
  const events = new EventBus();
  const ledger = new Ledger(new PrismaLedgerStore(db));
  const store =
    o.store ??
    new S3Store({
      endpoint: cfg.S3_ENDPOINT,
      region: cfg.S3_REGION,
      bucket: cfg.S3_BUCKET,
      accessKeyId: cfg.S3_ACCESS_KEY_ID,
      secretAccessKey: cfg.S3_SECRET_ACCESS_KEY,
      forcePathStyle: cfg.S3_FORCE_PATH_STYLE,
    });
  const chain =
    o.chain !== undefined
      ? o.chain
      : cfg.CHAIN_ID && cfg.RPC_URL
        ? new ViemChainClient({ chainId: cfg.CHAIN_ID, rpcUrl: cfg.RPC_URL, facilitatorPrivateKey: cfg.FACILITATOR_PRIVATE_KEY as `0x${string}` | undefined })
        : null;
  const payments = new PaymentService({ db, ledger, events, cfg, chain });

  // The meter and the manager reference each other (pause on zero balance / settle on session end).
  let manager!: ProfileManager;
  const meter = new Meter({ db, ledger, events, pauseProfile: (id, reason) => manager.pause(id, reason), log: o.log });
  manager = new ProfileManager({
    db,
    runtime,
    store,
    events,
    masterKey,
    limits: resourceLimits(cfg),
    maxActivePerUser: cfg.MAX_ACTIVE_PER_USER,
    idleTimeoutMs: cfg.IDLE_TIMEOUT_MIN * 60_000,
    takeoverIdleTimeoutMs: cfg.TAKEOVER_IDLE_TIMEOUT_MIN * 60_000,
    maxArchiveBytes: cfg.MAX_ARCHIVE_MB * 1024 * 1024,
    allowCidrs: cfg.RUNTIME_ALLOW_CIDRS,
    canStart: async (userId) => (await ledger.balance(userId)) > 0,
    onSessionEnded: (id) => meter.settle(id),
    log: o.log,
  });

  return {
    cfg,
    db,
    runtime,
    store,
    events,
    manager,
    ledger,
    meter,
    payments,
    masterKey,
    ticketKey: ticketKey(masterKey),
    mailer: o.mailer ?? createMailer(cfg.SMTP_URL, cfg.MAIL_FROM, (m) => (o.log ?? console).info({}, m)),
  };
}
