import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

// ------------------------------------------------------------------ API keys

/** API keys look like `pwsr_<8 char prefix>_<43 char secret>`. Only sha256(key) is stored. */
export function generateApiKey(): { key: string; prefix: string; hash: string } {
  const prefix = randomBytes(6).toString("base64url").replace(/[-_]/g, "x").slice(0, 8);
  const key = `pwsr_${prefix}_${randomToken(32)}`;
  return { key, prefix, hash: sha256(key) };
}

export function parseApiKey(key: string): { prefix: string } | null {
  const m = /^pwsr_([A-Za-z0-9]{8})_[A-Za-z0-9_-]{43}$/.exec(key);
  return m ? { prefix: m[1]! } : null;
}

export function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

// ------------------------------------------------------------------ dashboard sessions

/** Dashboard session tokens: `pss_<secret>`, sent as `Authorization: Bearer pss_...`. */
export function generateSessionToken(): { token: string; hash: string } {
  const token = `pss_${randomToken(32)}`;
  return { token, hash: sha256(token) };
}

// ------------------------------------------------------------------ tickets

/**
 * Short-lived signed tickets let the dashboard's browser open the live-view
 * WebSocket and the event stream directly on the API (EventSource/WebSocket
 * cannot send Authorization headers). Signed with a key derived from MASTER_KEY.
 */
export interface Ticket {
  sub: string; // user id
  scope: "live" | "events";
  pid?: string; // profile id for live tickets
  exp: number; // unix seconds
}

export function ticketKey(masterKey: Buffer): Buffer {
  return createHmac("sha256", masterKey).update("pawser:tickets:v1").digest();
}

export function signTicket(key: Buffer, t: Omit<Ticket, "exp">, ttlSeconds = 60): string {
  const body = Buffer.from(JSON.stringify({ ...t, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString("base64url");
  const sig = createHmac("sha256", key).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyTicket(key: Buffer, ticket: string, scope: Ticket["scope"]): Ticket | null {
  const [body, sig] = ticket.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", key).update(body).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const t = JSON.parse(Buffer.from(body, "base64url").toString()) as Ticket;
    if (t.scope !== scope || t.exp < Date.now() / 1000) return null;
    return t;
  } catch {
    return null;
  }
}
