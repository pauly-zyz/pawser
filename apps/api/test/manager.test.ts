// Phase 2 integration: encrypted persistence, idle auto-pause, resume with session intact.
// Needs Docker + the browser-node image + TEST_DATABASE_URL.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { defaultContext } from "@pawser/browser";
import { DockerRuntime } from "@pawser/runtime";
import { EventBus } from "../src/events.ts";
import { ProfileManager } from "../src/profiles/manager.ts";
import { generateWrappedKey } from "../src/storage/crypto.ts";
import { MemoryStore } from "../src/storage/s3.ts";
import type { Db } from "../src/db.ts";
import { dbUrl, dockerEnabled, masterKey, resetDb, startSite, testDb } from "./helpers.ts";

describe.skipIf(!dockerEnabled || !dbUrl)("ProfileManager (docker + db)", () => {
  let db: Db;
  let site: Server;
  const key = masterKey();
  const store = new MemoryStore();
  const runtime = new DockerRuntime({
    image: process.env.PAWSER_BROWSER_IMAGE ?? "pawser/browser-node:dev",
    access: "direct",
    namePrefix: "pawser-mtest",
    allowCidrs: ["172.16.0.0/12", "192.168.0.0/16"],
  });
  let manager: ProfileManager;
  let userId: string;
  let profileId: string;

  beforeAll(async () => {
    db = testDb();
    site = await startSite();
  });
  afterAll(async () => {
    await manager?.shutdown();
    site?.close();
    await db?.$disconnect();
  });
  beforeEach(async () => {
    await resetDb(db);
    const user = await db.user.create({ data: { email: "dog@example.com" } });
    userId = user.id;
    const p = await db.browserProfile.create({ data: { userId, name: "main", wrappedKey: "pending" } });
    profileId = p.id;
    await db.browserProfile.update({ where: { id: p.id }, data: { wrappedKey: generateWrappedKey(key, p.id) } });
    manager = new ProfileManager({
      db,
      runtime,
      store,
      events: new EventBus(),
      masterKey: key,
      limits: { cpus: 1, memoryMb: 1024, pids: 512 },
      maxActivePerUser: 1,
      idleTimeoutMs: 60_000,
      takeoverIdleTimeoutMs: 120_000,
      maxArchiveBytes: 256 * 1024 * 1024,
      canStart: async () => true,
    });
  });

  async function siteUrl(): Promise<string> {
    const net = await runtime.docker.getNetwork(runtime.networkName(userId)).inspect();
    return `http://${net.IPAM!.Config![0]!.Gateway}:${(site.address() as AddressInfo).port}`;
  }

  it("pauses to an encrypted archive and resumes logged in with tabs", async () => {
    let live = await manager.open(profileId);
    const url = await siteUrl();
    const ctx = defaultContext(live.browser);
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(`${url}/login`);
    expect(await page.textContent("h1")).toBe("logged in as beagle");
    await (await ctx.newPage()).goto(`${url}/tab-two`);

    await manager.pause(profileId);
    let p = await db.browserProfile.findUniqueOrThrow({ where: { id: profileId } });
    expect(p.status).toBe("stopped");
    expect(p.archiveKey).toBeTruthy();
    expect((p.lastTabs as string[]).length).toBe(2);
    const blob = store.objects.get(p.archiveKey!)!;
    expect(blob.subarray(0, 5).toString()).toBe("PWSR1");
    // Ciphertext must not leak the cookie value.
    expect(blob.includes(Buffer.from("beagle"))).toBe(false);
    const sessions = await db.runtimeSession.findMany({ where: { profileId } });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.endedAt).not.toBeNull();

    live = await manager.open(profileId);
    const urls = defaultContext(live.browser).pages().map((pg) => new URL(pg.url()).pathname).sort();
    expect(urls).toEqual(["/", "/tab-two"]);
    const check = await defaultContext(live.browser).newPage();
    await check.goto(url);
    expect(await check.textContent("h1")).toBe("logged in as beagle");

    // The previous archive is replaced, not accumulated.
    await manager.pause(profileId);
    p = await db.browserProfile.findUniqueOrThrow({ where: { id: profileId } });
    expect([...store.objects.keys()]).toEqual([p.archiveKey]);
  }, 240_000);

  it("auto-pauses an idle profile and enforces the active limit", async () => {
    await manager.open(profileId);
    const other = await db.browserProfile.create({ data: { userId, name: "second", wrappedKey: generateWrappedKey(key, "x") } });
    await expect(manager.open(other.id)).rejects.toMatchObject({ code: "too_many_active_profiles" });

    // Not idle yet.
    expect(await manager.reapIdle()).toEqual([]);
    // Pretend 11 minutes passed without an action.
    expect(await manager.reapIdle(new Date(Date.now() + 11 * 60_000))).toEqual([profileId]);
    const p = await db.browserProfile.findUniqueOrThrow({ where: { id: profileId } });
    expect(p.status).toBe("stopped");
    expect(p.statusMessage).toBe("idle_timeout");
    expect(await runtime.get(profileId)).toBeNull();
  }, 180_000);
});
