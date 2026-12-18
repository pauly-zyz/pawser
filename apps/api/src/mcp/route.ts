import type { FastifyInstance } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { requireAuth, type KeyAuth } from "../auth/auth.ts";
import { handlePaymentHeader, sendPaymentRequired } from "../billing/x402-http.ts";
import type { Services } from "../services.ts";
import { buildMcpServer } from "./server.ts";

/** Tools that run the browser and therefore consume credit minutes. */
const BILLABLE = new Set(["open_profile", "navigate", "click", "type", "press_key", "scroll", "snapshot", "screenshot", "tabs", "wait_for"]);

function callsBillableTool(body: unknown): boolean {
  const msgs = Array.isArray(body) ? body : [body];
  return msgs.some((m) => {
    const x = m as { method?: string; params?: { name?: string } };
    return x?.method === "tools/call" && BILLABLE.has(x.params?.name ?? "");
  });
}

/**
 * Streamable HTTP MCP endpoint, stateless: each POST gets a fresh server bound
 * to the caller's API key. Paid via x402: when the caller is out of credits,
 * billable tool calls get HTTP 402 with payment requirements; retrying with a
 * PAYMENT-SIGNATURE header settles the payment and runs the call.
 */
export async function mcpRoutes(app: FastifyInstance, s: Services) {
  const keyAuth = requireAuth(s, ["api_key"]);
  const keyFor = (req: { auth?: { kind: string; apiKeyId?: string } }) => `key:${req.auth?.apiKeyId ?? "anon"}`;

  app.post(
    "/mcp",
    {
      preHandler: keyAuth,
      config: { rateLimit: { max: s.cfg.RATE_LIMIT_PER_MIN, timeWindow: "1 minute", keyGenerator: keyFor } },
    },
    async (req, reply) => {
      const auth = req.auth as KeyAuth;
      const resource = `${s.cfg.PUBLIC_API_URL}/mcp`;
      if (s.payments.enabled) {
        const paid = await handlePaymentHeader(s, req, reply, auth.userId, resource);
        if (paid === "replied") return reply;
        if (paid === "none" && callsBillableTool(req.body) && (await s.ledger.balance(auth.userId)) <= 0) {
          return sendPaymentRequired(
            reply,
            await s.payments.paymentRequired(auth.userId, s.cfg.TOPUP_MINUTES, resource, "No credit minutes left. Pay to continue."),
          );
        }
      }
      const server = buildMcpServer(s, auth);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      reply.hijack();
      for (const [k, v] of Object.entries(reply.getHeaders())) if (v !== undefined) reply.raw.setHeader(k, v as string);
      reply.raw.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    },
  );

  // Stateless server: no standalone SSE stream and no sessions to delete.
  const notAllowed = async (_req: unknown, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) =>
    reply.code(405).send({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  app.get("/mcp", { preHandler: keyAuth }, notAllowed);
  app.delete("/mcp", { preHandler: keyAuth }, notAllowed);
}
