import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDb } from "./db.ts";
import { createRuntime } from "./runtime.ts";

const cfg = loadConfig();
const db = createDb(cfg.DATABASE_URL);
const runtime = createRuntime(cfg);
const app = await buildApp({ cfg, db, runtime });

const close = async () => {
  await app.close();
  await db.$disconnect();
  process.exit(0);
};
process.on("SIGTERM", close);
process.on("SIGINT", close);

await app.listen({ host: cfg.HOST, port: cfg.PORT });
