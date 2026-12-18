import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createServices } from "./container.ts";
import { createDb } from "./db.ts";
import { createRuntime } from "./runtime.ts";

const cfg = loadConfig();
const db = createDb(cfg.DATABASE_URL);
const runtime = createRuntime(cfg);

const log = {
  info: (o: object, msg?: string) => console.log(JSON.stringify({ level: "info", msg, ...o })),
  error: (o: object, msg?: string) => console.error(JSON.stringify({ level: "error", msg, ...o })),
};
const s = createServices(cfg, db, runtime, { log });
const app = await buildApp(s);

await s.store.ensureBucket();
await s.manager.reconcile();
s.manager.startBackground();
s.meter.start();
if (s.payments.enabled) {
  s.payments
    .tokenInfo()
    .then((t) => log.info({ scheme: t.scheme, domain: t.domain }, "x402 payments enabled"))
    .catch((e) => log.error({ err: String(e) }, "x402 token detection failed"));
}

let closing = false;
const close = async () => {
  if (closing) return;
  closing = true;
  log.info({}, "shutting down: saving running profiles");
  s.meter.stop();
  await app.close();
  await s.manager.shutdown();
  await db.$disconnect();
  process.exit(0);
};
process.on("SIGTERM", close);
process.on("SIGINT", close);

await app.listen({ host: cfg.HOST, port: cfg.PORT });
