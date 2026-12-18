import Fastify, { type FastifyInstance } from "fastify";
import type { Runtime } from "@pawser/runtime";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";

export interface AppDeps {
  cfg: Config;
  db: Db;
  runtime: Runtime;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.cfg.NODE_ENV === "test" ? false : { level: "info", redact: ["req.headers.authorization", "req.headers.cookie"] },
    trustProxy: true,
  });

  app.get("/healthz", async () => {
    await deps.db.$queryRaw`SELECT 1`;
    return { ok: true };
  });

  return app;
}
