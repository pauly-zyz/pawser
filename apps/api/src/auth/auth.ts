import type { FastifyReply, FastifyRequest } from "fastify";
import type { Services } from "../services.ts";
import { AppError } from "../errors.ts";
import { parseApiKey, safeEqualHex, sha256 } from "./tokens.ts";

export interface SessionAuth {
  kind: "session";
  userId: string;
  email: string;
}
export interface KeyAuth {
  kind: "api_key";
  userId: string;
  apiKeyId: string;
  /** Set when the key is scoped to a single profile. */
  profileId: string | null;
}
export type Auth = SessionAuth | KeyAuth;

function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  if (!h) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  return m ? m[1]! : null;
}

export async function authenticate(s: Services, req: FastifyRequest): Promise<Auth | null> {
  const token = bearer(req);
  if (!token) return null;
  if (token.startsWith("pss_")) {
    const session = await s.db.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
    if (!session || session.expiresAt < new Date()) return null;
    return { kind: "session", userId: session.userId, email: session.user.email };
  }
  const parsed = parseApiKey(token);
  if (!parsed) return null;
  const key = await s.db.apiKey.findUnique({ where: { prefix: parsed.prefix } });
  if (!key || key.revokedAt || !safeEqualHex(key.keyHash, sha256(token))) return null;
  // Touch at most once a minute.
  if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) {
    await s.db.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  }
  return { kind: "api_key", userId: key.userId, apiKeyId: key.id, profileId: key.profileId };
}

declare module "fastify" {
  interface FastifyRequest {
    auth?: Auth;
  }
}

export function requireAuth(s: Services, kinds: Auth["kind"][]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const auth = req.auth ?? (await authenticate(s, req));
    if (!auth || !kinds.includes(auth.kind)) {
      reply.header("www-authenticate", 'Bearer realm="pawser"');
      throw new AppError("unauthorized", "Missing or invalid credentials", 401);
    }
    req.auth = auth;
  };
}
