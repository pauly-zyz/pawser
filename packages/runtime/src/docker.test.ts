// Integration test against a real Docker daemon and the browser-node image.
// Run with: PAWSER_DOCKER_TESTS=1 pnpm test   (after `pnpm image:browser`)
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectBrowser, defaultContext } from "@pawser/browser";
import { DockerRuntime } from "./docker.ts";

const enabled = process.env.PAWSER_DOCKER_TESTS === "1";
const image = process.env.PAWSER_BROWSER_IMAGE ?? "pawser/browser-node:dev";
const limits = { cpus: 1, memoryMb: 1024, pids: 512 };

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** A tiny "website" with a login that sets a persistent cookie. */
function startSite(): Promise<Server> {
  const server = createServer((req, res) => {
    const cookie = req.headers.cookie ?? "";
    if (req.url === "/login") {
      res.writeHead(302, { "set-cookie": "session=beagle; Max-Age=86400; Path=/; HttpOnly", location: "/" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    const who = /session=(\w+)/.exec(cookie)?.[1];
    res.end(`<title>${req.url}</title><h1>${who ? `logged in as ${who}` : "anonymous"}</h1>`);
  });
  return new Promise((r) => server.listen(0, "0.0.0.0", () => r(server)));
}

describe.skipIf(!enabled)("DockerRuntime (docker)", () => {
  const runtime = new DockerRuntime({
    image,
    access: "direct",
    namePrefix: "pawser-test",
    // Test-only: let the browser reach the test site served from the Docker host.
    allowCidrs: ["172.16.0.0/12", "192.168.0.0/16"],
  });
  const profileId = `p${Date.now()}`;
  const userId = "testuser";
  let site: Server;
  let siteUrl: string;

  beforeAll(async () => {
    site = await startSite();
  });
  afterAll(async () => {
    await runtime.stop(profileId).catch(() => undefined);
    site?.close();
  });

  it("starts, survives a pause, and resumes logged in with tabs restored", async () => {
    const first = await runtime.start({ profileId, userId, limits });
    const net = await runtime.docker.getNetwork(runtime.networkName(userId)).inspect();
    const gateway = net.IPAM?.Config?.[0]?.Gateway as string;
    siteUrl = `http://${gateway}:${(site.address() as AddressInfo).port}`;

    let browser = await connectBrowser(first.endpoints);
    let ctx = defaultContext(browser);
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(`${siteUrl}/login`);
    expect(await page.textContent("h1")).toBe("logged in as beagle");
    const second = await ctx.newPage();
    await second.goto(`${siteUrl}/second-tab`);

    // Private network access from the page is refused: by managed policy for
    // well-known names, and by the container firewall for any private IP.
    const probe = await ctx.newPage();
    for (const url of ["http://localhost:8080/healthz", "http://10.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://100.64.0.1/"]) {
      await expect(probe.goto(url, { timeout: 5_000 })).rejects.toThrow(/ERR_/);
    }
    await probe.close();
    await page.goto(`${siteUrl}/first-tab`);
    await browser.close();

    let archive: Buffer | undefined;
    await runtime.stop(profileId, { save: async (s) => void (archive = await collect(s)) });
    expect(archive!.length).toBeGreaterThan(10_000);
    expect(await runtime.get(profileId)).toBeNull();

    // Resume: getArchive returns entries under "data/", which is what /profile expects.
    const { Readable } = await import("node:stream");
    const resumed = await runtime.start({ profileId, userId, limits, restore: Readable.from(archive!) });
    browser = await connectBrowser(resumed.endpoints);
    ctx = defaultContext(browser);
    await expect.poll(() => ctx.pages().map((p) => new URL(p.url()).pathname).sort(), { timeout: 15_000 }).toEqual([
      "/first-tab",
      "/second-tab",
    ]);
    const p2 = ctx.pages()[0]!;
    await p2.goto(siteUrl);
    expect(await p2.textContent("h1")).toBe("logged in as beagle");
    await browser.close();
  }, 180_000);
});
