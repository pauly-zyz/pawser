import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "../auth/auth.ts";
import { signTicket } from "../auth/tokens.ts";
import { Errors } from "../errors.ts";
import { handBack, takeOver } from "../profiles/control.ts";
import { createProfile, getOwnedProfile, publicProfileSelect } from "../profiles/service.ts";
import type { Services } from "../services.ts";

const idParam = z.object({ id: z.string().min(1).max(64) });

export async function profileRoutes(app: FastifyInstance, s: Services) {
  const session = { preHandler: requireAuth(s, ["session"]) };

  app.get("/v1/profiles", session, async (req) => {
    const profiles = await s.db.browserProfile.findMany({
      where: { userId: req.auth!.userId, deletedAt: null },
      select: { ...publicProfileSelect, humanRequests: { where: { status: "open" }, select: { id: true, reason: true, createdAt: true } } },
      orderBy: { createdAt: "asc" },
    });
    return { profiles };
  });

  app.post("/v1/profiles", session, async (req, reply) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(req.body);
    const profile = await createProfile(s, req.auth!.userId, name);
    reply.code(201);
    return { profile };
  });

  app.get("/v1/profiles/:id", session, async (req) => {
    const { id } = idParam.parse(req.params);
    await getOwnedProfile(s, req.auth!.userId, id);
    const profile = await s.db.browserProfile.findUniqueOrThrow({
      where: { id },
      select: {
        ...publicProfileSelect,
        humanRequests: { orderBy: { createdAt: "desc" }, take: 20, select: { id: true, reason: true, status: true, createdAt: true, resolvedAt: true } },
      },
    });
    return { profile, live: !!s.manager.getLive(id) };
  });

  app.patch("/v1/profiles/:id", session, async (req) => {
    const { id } = idParam.parse(req.params);
    const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(req.body);
    await getOwnedProfile(s, req.auth!.userId, id);
    return { profile: await s.db.browserProfile.update({ where: { id }, data: { name }, select: publicProfileSelect }) };
  });

  app.delete("/v1/profiles/:id", session, async (req) => {
    const { id } = idParam.parse(req.params);
    await getOwnedProfile(s, req.auth!.userId, id);
    await s.manager.delete(id);
    return { ok: true };
  });

  app.post("/v1/profiles/:id/open", session, async (req) => {
    const { id } = idParam.parse(req.params);
    await getOwnedProfile(s, req.auth!.userId, id);
    await s.manager.open(id);
    return { ok: true };
  });

  app.post("/v1/profiles/:id/pause", session, async (req) => {
    const { id } = idParam.parse(req.params);
    await getOwnedProfile(s, req.auth!.userId, id);
    await s.manager.pause(id, "requested");
    return { ok: true };
  });

  app.post("/v1/profiles/:id/takeover", session, async (req) => {
    const { id } = idParam.parse(req.params);
    await getOwnedProfile(s, req.auth!.userId, id);
    await takeOver(s, id);
    return { ok: true };
  });

  app.post("/v1/profiles/:id/handback", session, async (req) => {
    const { id } = idParam.parse(req.params);
    await getOwnedProfile(s, req.auth!.userId, id);
    await handBack(s, id);
    return { ok: true };
  });

  app.get("/v1/profiles/:id/logs", session, async (req) => {
    const { id } = idParam.parse(req.params);
    const { cursor, limit } = z
      .object({ cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) })
      .parse(req.query);
    await getOwnedProfile(s, req.auth!.userId, id);
    const logs = await s.db.actionLog.findMany({
      where: { profileId: id },
      orderBy: { createdAt: "desc" },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, tool: true, args: true, ok: true, result: true, durationMs: true, createdAt: true },
    });
    const next = logs.length > limit ? logs.pop()!.id : null;
    return { logs, nextCursor: next };
  });

  /** Short-lived ticket for the live-view WebSocket (browsers cannot send auth headers on WebSockets). */
  app.post("/v1/profiles/:id/live-ticket", session, async (req) => {
    const { id } = idParam.parse(req.params);
    await getOwnedProfile(s, req.auth!.userId, id);
    if (!s.manager.getLive(id)) throw Errors.notOpen();
    const ticket = signTicket(s.ticketKey, { sub: req.auth!.userId, scope: "live", pid: id }, 60);
    const wsBase = s.cfg.PUBLIC_API_URL.replace(/^http/, "ws");
    return { url: `${wsBase}/v1/live/${id}?ticket=${encodeURIComponent(ticket)}` };
  });

  app.post("/v1/events-ticket", session, async (req) => {
    const ticket = signTicket(s.ticketKey, { sub: req.auth!.userId, scope: "events" }, 60);
    return { url: `${s.cfg.PUBLIC_API_URL}/v1/events?ticket=${encodeURIComponent(ticket)}` };
  });
}
