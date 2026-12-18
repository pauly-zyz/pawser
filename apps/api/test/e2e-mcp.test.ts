// End-to-end: a real HTTP API with a real browser container, driven by the
// official MCP client exactly like Claude Code / Claude Desktop would.
// Needs Docker + browser-node image + TEST_DATABASE_URL.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { decodeHeader, encodeHeader, transferWithAuthorizationTypes, type PaymentRequired } from "@pawser/payments";
import { FakeChain } from "@pawser/payments/testing";
import { DockerRuntime } from "@pawser/runtime";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createServices } from "../src/container.ts";
import type { Services } from "../src/services.ts";
import { MemoryStore } from "../src/storage/s3.ts";
import { dbUrl, dockerEnabled, resetDb, startSite, testDb } from "./helpers.ts";

const CHAIN_ID = 46630;
const USDG = "0x00000000000000000000000000000000000000a5";
const TREASURY = "0x00000000000000000000000000000000000000b0";

describe.skipIf(!dockerEnabled || !dbUrl)("MCP end-to-end (docker + db)", { timeout: 180_000 }, () => {
  const db = dbUrl ? testDb() : (undefined as never);
  const chain = new FakeChain(CHAIN_ID);
  const wallet = privateKeyToAccount(generatePrivateKey());
  const mails: { to: string; link: string }[] = [];
  let s: Services;
  let app: FastifyInstance;
  let base: string;
  let site: Server;
  let siteUrl: string;
  let session: string;
  let apiKey: string;
  let profileId: string;

  const api = async (method: string, path: string, body?: unknown, token = session) => {
    const res = await fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => null)) as any };
  };

  async function mcp(key = apiKey) {
    const client = new Client({ name: "e2e", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
    return client;
  }
  const text = (r: any) => (r.content as { type: string; text?: string }[]).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  const errorCode = (r: any) => (r.isError ? JSON.parse(text(r)).error.code : null);

  beforeAll(async () => {
    await resetDb(db);
    site = await startSite();
    const cfg = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: dbUrl!,
      MASTER_KEY: randomBytes(32).toString("base64"),
      S3_ACCESS_KEY_ID: "x",
      S3_SECRET_ACCESS_KEY: "x",
      RUNTIME_ALLOW_CIDRS: "172.16.0.0/12,192.168.0.0/16",
      RUNTIME_DISABLE_IPV6: "false",
      FREE_CREDIT_MINUTES: "30",
      MAX_ACTIVE_PER_USER: "1",
      RATE_LIMIT_PER_MIN: "1000",
      CHAIN_ID: String(CHAIN_ID),
      RPC_URL: "http://unused.invalid",
      USDG_ADDRESS: USDG,
      TREASURY_ADDRESS: TREASURY,
      PRICE_PER_MINUTE_ATOMIC: "1000",
      TOPUP_MINUTES: "60",
    });
    const runtime = new DockerRuntime({ image: process.env.PAWSER_BROWSER_IMAGE ?? "pawser/browser-node:dev", access: "direct", namePrefix: "pawser-e2e", allowCidrs: cfg.RUNTIME_ALLOW_CIDRS });
    s = createServices(cfg, db, runtime, {
      store: new MemoryStore(),
      chain,
      mailer: { sendMagicLink: async (to, link) => void mails.push({ to, link }) },
    });
    app = await buildApp(s);
    await app.listen({ host: "127.0.0.1", port: 0 });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    (s.cfg as { PUBLIC_API_URL: string }).PUBLIC_API_URL = base;
  });

  afterAll(async () => {
    await s?.manager.shutdown();
    await app?.close();
    site?.close();
    await db?.$disconnect();
  });

  it("signs in with a magic link and gets free credits", async () => {
    const r1 = await fetch(`${base}/v1/auth/magic-link`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "Agent@Example.com" }) });
    expect(r1.status).toBe(200);
    const token = new URL(mails[0]!.link).searchParams.get("token")!;
    const r2 = await fetch(`${base}/v1/auth/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
    const body = (await r2.json()) as { token: string; isNew: boolean };
    expect(body.isNew).toBe(true);
    session = body.token;
    // Single use.
    const again = await fetch(`${base}/v1/auth/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
    expect(again.status).toBe(400);
    const me = await api("GET", "/v1/me");
    expect(me.json.user.email).toBe("agent@example.com");
    expect(me.json.creditMinutes).toBe(30);
  });

  it("creates a profile and an API key", async () => {
    const p = await api("POST", "/v1/profiles", { name: "work" });
    expect(p.status).toBe(201);
    profileId = p.json.profile.id;
    const k = await api("POST", "/v1/api-keys", { name: "claude" });
    expect(k.status).toBe(201);
    apiKey = k.json.key;
    expect(k.json.mcpConfig.mcpServers.pawser.headers.Authorization).toBe(`Bearer ${apiKey}`);
    // Keys are not usable as dashboard sessions, and vice versa.
    expect((await api("GET", "/v1/me", undefined, apiKey)).status).toBe(401);
    expect((await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${session}`, "content-type": "application/json" }, body: "{}" })).status).toBe(401);
  });

  it("lists all tools", async () => {
    const client = await mcp();
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(
      ["click", "close_profile", "navigate", "open_profile", "press_key", "request_human", "screenshot", "scroll", "snapshot", "tabs", "type", "wait_for"].sort(),
    );
    await client.close();
  });

  it("drives the browser, blocks private networks, and logs with redaction", async () => {
    const client = await mcp();
    const opened = await client.callTool({ name: "open_profile", arguments: {} });
    expect(opened.isError).toBeFalsy();

    const net = await s.runtime instanceof DockerRuntime ? await (s.runtime as DockerRuntime).docker.getNetwork((s.runtime as DockerRuntime).networkName((await db.user.findFirstOrThrow()).id)).inspect() : null;
    siteUrl = `http://${net!.IPAM!.Config![0]!.Gateway}:${(site.address() as AddressInfo).port}`;

    const nav = await client.callTool({ name: "navigate", arguments: { url: `${siteUrl}/login` } });
    expect(text(nav)).toContain("Test site /");

    const snap = text(await client.callTool({ name: "snapshot", arguments: {} }));
    expect(snap).toContain("logged in as beagle");
    const nameRef = /textbox "Your name" \[ref=(\w+)\]/.exec(snap)![1]!;
    const pwRef = /textbox "Password" \[ref=(\w+)\]/.exec(snap)![1]!;
    const btnRef = /button "Greet" \[ref=(\w+)\]/.exec(snap)![1]!;

    await client.callTool({ name: "type", arguments: { ref: nameRef, text: "Snoopy" } });
    await client.callTool({ name: "type", arguments: { ref: pwRef, text: "hunter2-secret" } });
    await client.callTool({ name: "click", arguments: { ref: btnRef } });
    expect(text(await client.callTool({ name: "snapshot", arguments: {} }))).toContain("hello Snoopy");

    const shot = await client.callTool({ name: "screenshot", arguments: {} });
    expect((shot.content as { type: string }[]).some((c) => c.type === "image")).toBe(true);

    const tabs = await client.callTool({ name: "tabs", arguments: { action: "new", url: `${siteUrl}/other` } });
    expect(JSON.parse(text(tabs)).tabs.length).toBeGreaterThanOrEqual(2);
    expect(text(await client.callTool({ name: "wait_for", arguments: { text: "logged in as beagle" } }))).not.toContain("error");

    for (const url of ["http://localhost:8080/", "http://127.0.0.1/", "http://10.1.2.3/", "http://169.254.169.254/latest/meta-data/", "http://2130706433/"]) {
      expect(errorCode(await client.callTool({ name: "navigate", arguments: { url } }))).toBe("private_network_blocked");
    }
    expect(errorCode(await client.callTool({ name: "navigate", arguments: { url: "file:///etc/passwd" } }))).toBe("url_not_allowed");

    const logs = await db.actionLog.findMany({ where: { profileId }, orderBy: { createdAt: "asc" } });
    const typed = logs.filter((l) => l.tool === "type").map((l) => (l.args as { text: string }).text);
    expect(typed).toEqual(["Snoopy", "[REDACTED]"]);
    expect(JSON.stringify(logs)).not.toContain("hunter2");
    expect(JSON.stringify(logs)).not.toContain("session=beagle");
    await client.close();
  });

  it("locks the agent out during human takeover", async () => {
    const client = await mcp();
    const req = await client.callTool({ name: "request_human", arguments: { reason: "2FA code needed" } });
    expect(req.isError).toBeFalsy();
    expect(errorCode(await client.callTool({ name: "snapshot", arguments: {} }))).toBe("human_in_control");
    const profile = await api("GET", `/v1/profiles/${profileId}`);
    expect(profile.json.profile.status).toBe("human_takeover");
    expect(profile.json.profile.humanRequests[0].reason).toBe("2FA code needed");

    // A live-view ticket can be issued while running.
    const ticket = await api("POST", `/v1/profiles/${profileId}/live-ticket`);
    expect(ticket.json.url).toMatch(/^ws:\/\/.+\/v1\/live\/.+\?ticket=/);

    expect((await api("POST", `/v1/profiles/${profileId}/handback`)).status).toBe(200);
    expect(errorCode(await client.callTool({ name: "snapshot", arguments: {} }))).toBeNull();
    // Dashboard can also take over directly.
    expect((await api("POST", `/v1/profiles/${profileId}/takeover`)).status).toBe(200);
    expect(errorCode(await client.callTool({ name: "navigate", arguments: { url: siteUrl } }))).toBe("human_in_control");
    await api("POST", `/v1/profiles/${profileId}/handback`);
    await client.close();
  });

  it("is still logged in after close_profile + open_profile", async () => {
    const client = await mcp();
    const closed = await client.callTool({ name: "close_profile", arguments: {} });
    expect(closed.isError).toBeFalsy();
    expect((await api("GET", `/v1/profiles/${profileId}`)).json.profile.status).toBe("stopped");
    expect(errorCode(await client.callTool({ name: "snapshot", arguments: {} }))).toBe("profile_not_open");

    const opened = JSON.parse(text(await client.callTool({ name: "open_profile", arguments: {} })));
    expect(opened.tabs.length).toBeGreaterThanOrEqual(2);
    await client.callTool({ name: "navigate", arguments: { url: siteUrl } });
    expect(text(await client.callTool({ name: "snapshot", arguments: {} }))).toContain("logged in as beagle");
    await client.callTool({ name: "close_profile", arguments: {} });
    await client.close();
  });

  it("charges only while active", async () => {
    const sessions = await db.runtimeSession.findMany({ where: { profileId } });
    expect(sessions.length).toBe(2);
    expect(sessions.every((x) => x.endedAt && x.billedMinutes >= 1)).toBe(true);
    const billed = sessions.reduce((n, x) => n + x.billedMinutes, 0);
    const me = await api("GET", "/v1/me");
    expect(me.json.creditMinutes).toBe(30 - billed);
    // Paused: a meter tick charges nothing.
    await s.meter.tick(new Date(Date.now() + 30 * 60_000));
    expect((await api("GET", "/v1/me")).json.creditMinutes).toBe(30 - billed);
  });

  it("answers 402 when out of credits and accepts an x402 payment once", async () => {
    const user = await db.user.findFirstOrThrow();
    const balance = await s.ledger.balance(user.id);
    await db.creditLedgerEntry.create({ data: { userId: user.id, kind: "adjustment", deltaMinutes: -balance, idempotencyKey: "test:drain" } });

    const call = (headers: Record<string, string> = {}) =>
      fetch(`${base}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "open_profile", arguments: {} } }),
      });

    const r402 = await call();
    expect(r402.status).toBe(402);
    const required = decodeHeader<PaymentRequired>(r402.headers.get("payment-required")!)!;
    expect(required.x402Version).toBe(2);
    const req = required.accepts[0]!;
    expect(req).toMatchObject({ scheme: "exact", network: "eip155:46630", amount: "60000", asset: USDG, payTo: TREASURY });

    chain.balances.set(wallet.address.toLowerCase(), 1_000_000n);
    const now = Math.floor(Date.now() / 1000);
    const authorization = { from: wallet.address, to: TREASURY as `0x${string}`, value: req.amount, validAfter: String(now - 600), validBefore: String(now + 300), nonce: `0x${randomBytes(32).toString("hex")}` as `0x${string}` };
    const signature = await wallet.signTypedData({
      domain: { name: "Global Dollar", version: "1", chainId: CHAIN_ID, verifyingContract: USDG },
      types: transferWithAuthorizationTypes,
      primaryType: "TransferWithAuthorization",
      message: { ...authorization, value: BigInt(authorization.value), validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore) },
    });
    const header = encodeHeader({ x402Version: 2, resource: required.resource, accepted: req, payload: { signature, authorization } });

    const paid = await call({ "PAYMENT-SIGNATURE": header });
    expect(paid.status).toBe(200);
    const settlement = decodeHeader<{ success: boolean; transaction: string }>(paid.headers.get("payment-response")!)!;
    expect(settlement.success).toBe(true);
    expect(chain.balances.get(TREASURY.toLowerCase())).toBe(60000n);
    const payments = await db.payment.findMany();
    expect(payments).toHaveLength(1);
    expect(await s.ledger.balance(user.id)).toBeGreaterThanOrEqual(58); // 60 bought, ≥1 minute already used by open_profile

    // Replaying the same payment is rejected and credits nothing.
    const before = await s.ledger.balance(user.id);
    const replay = await fetch(`${base}/v1/credits/topup`, { method: "POST", headers: { authorization: `Bearer ${apiKey}`, "PAYMENT-SIGNATURE": header } });
    expect(replay.status).toBe(402);
    const replayResult = decodeHeader<{ success: boolean; errorReason: string }>(replay.headers.get("payment-response")!)!;
    expect(replayResult.success).toBe(false);
    expect(await s.ledger.balance(user.id)).toBe(before);
    expect(await db.payment.count()).toBe(1);
    await s.manager.pause(profileId);
  });

  it("rate limits per API key", async () => {
    (s.cfg as { RATE_LIMIT_PER_MIN: number }).RATE_LIMIT_PER_MIN = 1000; // route-level limit already applied at build time
    const k = await api("POST", "/v1/api-keys", { name: "spammy" });
    let limited = 0;
    for (let i = 0; i < 1010 && limited === 0; i++) {
      const r = await fetch(`${base}/mcp`, { method: "GET", headers: { authorization: `Bearer ${k.json.key}` } });
      if (r.status === 429) limited++;
    }
    expect(limited).toBe(1);
  });
});
