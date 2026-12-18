import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "../auth/auth.ts";
import { generateSessionToken, randomToken, sha256 } from "../auth/tokens.ts";
import { AppError } from "../errors.ts";
import type { Services } from "../services.ts";

const MAGIC_TTL_MS = 15 * 60_000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;

export async function authRoutes(app: FastifyInstance, s: Services) {
  // Request a sign-in link. Always answers 200 so it cannot be used to probe for accounts.
  app.post(
    "/v1/auth/magic-link",
    { config: { rateLimit: { max: 5, timeWindow: "10 minutes" } } },
    async (req) => {
      const { email } = z.object({ email: z.string().email().max(254) }).parse(req.body);
      const normalized = email.trim().toLowerCase();
      const token = randomToken(32);
      await s.db.magicLinkToken.create({
        data: { email: normalized, tokenHash: sha256(token), expiresAt: new Date(Date.now() + MAGIC_TTL_MS) },
      });
      const link = `${s.cfg.PUBLIC_DASHBOARD_URL}/auth/verify?token=${encodeURIComponent(token)}`;
      await s.mailer.sendMagicLink(normalized, link);
      return { ok: true };
    },
  );

  // Exchange a sign-in link token for a session token (called by the dashboard server).
  app.post("/v1/auth/verify", { config: { rateLimit: { max: 20, timeWindow: "10 minutes" } } }, async (req) => {
    const { token } = z.object({ token: z.string().min(20).max(200) }).parse(req.body);
    // Single use: consume atomically.
    const consumed = await s.db.magicLinkToken.updateMany({
      where: { tokenHash: sha256(token), consumedAt: null, expiresAt: { gt: new Date() } },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) throw new AppError("invalid_link", "This sign-in link is invalid or has expired.", 400);
    const row = await s.db.magicLinkToken.findUniqueOrThrow({ where: { tokenHash: sha256(token) } });

    let user = await s.db.user.findUnique({ where: { email: row.email } });
    const isNew = !user;
    if (!user) user = await s.db.user.create({ data: { email: row.email } });
    if (isNew) await s.ledger.grantSignup(user.id, s.cfg.FREE_CREDIT_MINUTES);

    const session = generateSessionToken();
    await s.db.session.create({
      data: { userId: user.id, tokenHash: session.hash, expiresAt: new Date(Date.now() + SESSION_TTL_MS) },
    });
    return { token: session.token, expiresAt: new Date(Date.now() + SESSION_TTL_MS), user: { id: user.id, email: user.email }, isNew };
  });

  app.post("/v1/auth/logout", { preHandler: requireAuth(s, ["session"]) }, async (req) => {
    const token = req.headers.authorization!.replace(/^Bearer\s+/i, "");
    await s.db.session.deleteMany({ where: { tokenHash: sha256(token) } });
    return { ok: true };
  });

  app.get("/v1/me", { preHandler: requireAuth(s, ["session"]) }, async (req) => {
    const user = await s.db.user.findUniqueOrThrow({ where: { id: req.auth!.userId } });
    return {
      user: { id: user.id, email: user.email, createdAt: user.createdAt },
      creditMinutes: await s.ledger.balance(user.id),
      limits: { maxProfiles: s.cfg.MAX_PROFILES_PER_USER, maxActive: s.cfg.MAX_ACTIVE_PER_USER, idleTimeoutMin: s.cfg.IDLE_TIMEOUT_MIN },
      mcpUrl: `${s.cfg.PUBLIC_API_URL}/mcp`,
    };
  });
}
