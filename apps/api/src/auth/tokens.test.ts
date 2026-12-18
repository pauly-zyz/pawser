import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateApiKey, parseApiKey, signTicket, ticketKey, verifyTicket } from "./tokens.ts";

describe("API keys", () => {
  it("generates parseable keys with a stable prefix", () => {
    const k = generateApiKey();
    expect(parseApiKey(k.key)?.prefix).toBe(k.prefix);
    expect(k.hash).toMatch(/^[0-9a-f]{64}$/);
  });
  it("rejects malformed keys", () => {
    expect(parseApiKey("pwsr_short_x")).toBeNull();
    expect(parseApiKey("Bearer something")).toBeNull();
  });
});

describe("tickets", () => {
  const key = ticketKey(randomBytes(32));
  it("verifies a fresh ticket for its scope only", () => {
    const t = signTicket(key, { sub: "u1", scope: "live", pid: "p1" });
    expect(verifyTicket(key, t, "live")?.pid).toBe("p1");
    expect(verifyTicket(key, t, "events")).toBeNull();
  });
  it("rejects tampered and expired tickets", () => {
    const t = signTicket(key, { sub: "u1", scope: "events" });
    const [body, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "u2", scope: "events", exp: 9e9 })).toString("base64url");
    expect(verifyTicket(key, `${forged}.${sig}`, "events")).toBeNull();
    expect(verifyTicket(key, `${body}.${sig}x`, "events")).toBeNull();
    expect(verifyTicket(key, signTicket(key, { sub: "u", scope: "events" }, -5), "events")).toBeNull();
  });
});
