import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import { ZodError } from "zod";
import { authenticate } from "./auth/auth.ts";
import { AppError } from "./errors.ts";
import { liveRoutes } from "./live/routes.ts";
import { mcpRoutes } from "./mcp/route.ts";
import { authRoutes } from "./routes/auth.ts";
import { billingRoutes } from "./routes/billing.ts";
import { keyRoutes } from "./routes/keys.ts";
import { profileRoutes } from "./routes/profiles.ts";
import type { Services } from "./services.ts";

export async function buildApp(s: Services): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      s.cfg.NODE_ENV === "test"
        ? false
        : { level: "info", redact: ["req.headers.authorization", "req.headers.cookie", 'req.headers["payment-signature"]', 'req.headers["x-payment"]'] },
    trustProxy: true,
    bodyLimit: 1024 * 1024,
  });

  await app.register(cors, {
    origin: (origin, cb) => cb(null, !origin || s.cfg.CORS_ORIGINS.includes(origin)),
    exposedHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-PAYMENT-RESPONSE", "Mcp-Session-Id"],
    allowedHeaders: ["authorization", "content-type", "payment-signature", "x-payment", "mcp-protocol-version", "mcp-session-id"],
  });

  // Rate limit per API key / session (falls back to client IP for anonymous calls).
  await app.register(rateLimit, {
    global: true,
    max: s.cfg.RATE_LIMIT_PER_MIN,
    timeWindow: "1 minute",
    keyGenerator: async (req) => {
      const auth = req.auth ?? (await authenticate(s, req).catch(() => null));
      if (auth) req.auth = auth;
      if (auth?.kind === "api_key") return `key:${auth.apiKeyId}`;
      if (auth?.kind === "session") return `user:${auth.userId}`;
      return `ip:${req.ip}`;
    },
    errorResponseBuilder: (_req, ctx) => ({
      statusCode: 429,
      error: { code: "rate_limited", message: `Too many requests. Retry in ${Math.ceil(ctx.ttl / 1000)}s.` },
    }),
  });
  await app.register(websocket, {
    options: {
      maxPayload: 4 * 1024 * 1024,
      // noVNC may request the "binary" subprotocol; browsers drop the socket if it is not echoed.
      handleProtocols: (protocols) => (protocols.has("binary") ? "binary" : false),
    },
  });

  app.setErrorHandler((err: FastifyError | AppError | ZodError, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: { code: err.code, message: err.message } });
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: { code: "invalid_request", message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") } });
    }
    const status = (err as FastifyError).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    const body = (err as { error?: unknown }).error;
    if (status === 429 && body) return reply.code(429).send({ error: body });
    return reply.code(status).send({ error: { code: status >= 500 ? "internal_error" : "bad_request", message: status >= 500 ? "Internal error" : err.message } });
  });

  app.get("/healthz", { config: { rateLimit: false } }, async () => {
    await s.db.$queryRaw`SELECT 1`;
    return { ok: true, live: s.manager.liveCount() };
  });

  app.get("/", { config: { rateLimit: false } }, async () => ({
    name: "Pawser API",
    mcp: `${s.cfg.PUBLIC_API_URL}/mcp`,
    docs: "https://github.com/pauly-zyz/pawser",
  }));

  await authRoutes(app, s);
  await profileRoutes(app, s);
  await keyRoutes(app, s);
  await billingRoutes(app, s);
  await liveRoutes(app, s);
  await mcpRoutes(app, s);
  return app;
}
