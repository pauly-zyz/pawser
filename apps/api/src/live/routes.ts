import type { FastifyInstance } from "fastify";
import WebSocket from "ws";
import { z } from "zod";
import { verifyTicket } from "../auth/tokens.ts";
import type { Services } from "../services.ts";
import { RfbClientFilter } from "./rfb-filter.ts";

const ACTIVITY_THROTTLE_MS = 30_000;

export async function liveRoutes(app: FastifyInstance, s: Services) {
  /**
   * Live view: WebSocket carrying RFB between noVNC in the dashboard and the
   * browser container's VNC bridge. Viewing is always allowed for the owner;
   * input is forwarded only while the profile is in human_takeover.
   */
  app.get("/v1/live/:id", { websocket: true }, async (client, req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const { ticket } = z.object({ ticket: z.string().default("") }).parse(req.query);
    const t = verifyTicket(s.ticketKey, ticket, "live");
    const live = s.manager.getLive(id);
    if (!t || t.pid !== id || !live || live.userId !== t.sub) {
      client.close(4401, "unauthorized");
      return;
    }

    let status = (await s.db.browserProfile.findUnique({ where: { id }, select: { status: true } }))?.status;
    const unsubscribe = s.events.subscribe(t.sub, (e) => {
      if (e.type === "profile.status" && e.profileId === id) {
        status = e.status;
        if (e.status === "stopped" || e.status === "pausing" || e.status === "error") client.close(4000, "profile stopped");
      }
    });

    let lastTouch = 0;
    const filter = new RfbClientFilter(
      () => status === "human_takeover",
      () => {
        if (Date.now() - lastTouch > ACTIVITY_THROTTLE_MS) {
          lastTouch = Date.now();
          void s.manager.touch(id).catch(() => undefined);
        }
      },
    );

    const upstream = new WebSocket(live.instance.endpoints.vncWsUrl, {
      headers: { "x-pawser-token": live.instance.endpoints.token },
      perMessageDeflate: false,
    });
    const pending: Buffer[] = [];
    const close = () => {
      unsubscribe();
      if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) upstream.close();
      if (client.readyState === WebSocket.OPEN) client.close();
    };

    upstream.on("open", () => {
      for (const b of pending.splice(0)) upstream.send(b);
    });
    upstream.on("message", (data) => client.readyState === WebSocket.OPEN && client.send(data as Buffer));
    upstream.on("close", close);
    upstream.on("error", close);

    client.on("message", (data: Buffer) => {
      let out: Buffer;
      try {
        out = filter.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      } catch {
        close();
        return;
      }
      if (out.length === 0) return;
      if (upstream.readyState === WebSocket.OPEN) upstream.send(out);
      else pending.push(out);
    });
    client.on("close", close);
    client.on("error", close);
  });

  /** Server-sent events for the dashboard: status changes, human requests, actions, credits. */
  app.get("/v1/events", async (req, reply) => {
    const { ticket } = z.object({ ticket: z.string().default("") }).parse(req.query);
    const t = verifyTicket(s.ticketKey, ticket, "events");
    if (!t) return reply.code(401).send({ error: { code: "unauthorized", message: "invalid ticket" } });

    reply.hijack();
    const res = reply.raw;
    const origin = req.headers.origin;
    if (origin && s.cfg.CORS_ORIGINS.includes(origin)) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "origin");
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive" });
    res.write(`retry: 3000\n\n`);
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send("hello", { at: new Date().toISOString() });
    const unsubscribe = s.events.subscribe(t.sub, (e) => send(e.type, e));
    const ping = setInterval(() => res.write(`: ping\n\n`), 20_000);
    req.raw.on("close", () => {
      clearInterval(ping);
      unsubscribe();
    });
  });
}
