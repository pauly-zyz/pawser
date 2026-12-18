import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "../auth/auth.ts";
import { generateApiKey } from "../auth/tokens.ts";
import { AppError, Errors } from "../errors.ts";
import { getOwnedProfile } from "../profiles/service.ts";
import type { Services } from "../services.ts";

const MAX_KEYS = 25;

export async function keyRoutes(app: FastifyInstance, s: Services) {
  const session = { preHandler: requireAuth(s, ["session"]) };

  app.get("/v1/api-keys", session, async (req) => {
    const keys = await s.db.apiKey.findMany({
      where: { userId: req.auth!.userId, revokedAt: null },
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, prefix: true, profileId: true, lastUsedAt: true, createdAt: true, profile: { select: { name: true } } },
    });
    return { keys };
  });

  /** Creates a key. The full key is returned exactly once. */
  app.post("/v1/api-keys", session, async (req, reply) => {
    const body = z
      .object({ name: z.string().trim().min(1).max(60), profileId: z.string().max(64).optional() })
      .parse(req.body);
    if (body.profileId) await getOwnedProfile(s, req.auth!.userId, body.profileId);
    const count = await s.db.apiKey.count({ where: { userId: req.auth!.userId, revokedAt: null } });
    if (count >= MAX_KEYS) throw new AppError("too_many_api_keys", `At most ${MAX_KEYS} active API keys.`, 429);
    const k = generateApiKey();
    const row = await s.db.apiKey.create({
      data: { userId: req.auth!.userId, name: body.name, profileId: body.profileId ?? null, prefix: k.prefix, keyHash: k.hash },
    });
    reply.code(201);
    return {
      key: k.key,
      apiKey: { id: row.id, name: row.name, prefix: row.prefix, profileId: row.profileId, createdAt: row.createdAt },
      mcpConfig: { mcpServers: { pawser: { url: `${s.cfg.PUBLIC_API_URL}/mcp`, headers: { Authorization: `Bearer ${k.key}` } } } },
    };
  });

  app.delete("/v1/api-keys/:id", session, async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const r = await s.db.apiKey.updateMany({ where: { id, userId: req.auth!.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (r.count === 0) throw Errors.notFound("api_key");
    return { ok: true };
  });
}
