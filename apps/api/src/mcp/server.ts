import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import * as actions from "@pawser/browser";
import { ActionError, defaultContext, installNetworkGuard, type BrowserSession } from "@pawser/browser";
import type { KeyAuth } from "../auth/auth.ts";
import { AppError, Errors } from "../errors.ts";
import type { LiveProfile } from "../profiles/manager.ts";
import { createProfile, findProfile } from "../profiles/service.ts";
import { requestHuman } from "../profiles/control.ts";
import type { Services } from "../services.ts";
import { redactArgs } from "./redact.ts";

type Profile = NonNullable<Awaited<ReturnType<typeof findProfile>>>;

/** Tools that drive the browser and therefore need it running and not under human control. */
const profileArg = {
  profile: z
    .string()
    .max(100)
    .optional()
    .describe("Profile id or name. Not needed when the API key is scoped to one profile or you own a single profile."),
};

const targetArgs = {
  ref: z.string().max(20).optional().describe('Element ref from the latest snapshot, e.g. "e12" (preferred).'),
  selector: z.string().max(500).optional().describe("CSS / Playwright selector, used when no ref is given."),
};

function ok(data: unknown, image?: { data: string; mimeType: string }): CallToolResult {
  const content: CallToolResult["content"] = [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }];
  if (image) content.push({ type: "image", data: image.data, mimeType: image.mimeType });
  return { content };
}

function fail(code: string, message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: { code, message } }) }] };
}

/** Builds an MCP server bound to one authenticated API key (one per HTTP request; stateless). */
export function buildMcpServer(s: Services, auth: KeyAuth): McpServer {
  const server = new McpServer(
    { name: "pawser", version: "0.1.0", title: "Pawser — persistent cloud browser" },
    {
      instructions:
        "Pawser gives you a persistent Chrome profile that stays logged in. Call open_profile first, then use snapshot " +
        "(preferred over screenshot) to read the page and act with refs from it. If you hit a login you have no " +
        "credentials for, 2FA or a captcha, call request_human with the reason and wait; tools return " +
        "human_in_control until the human hands control back. Call close_profile when done to save and stop billing.",
    },
  );

  async function resolveProfile(idOrName: string | undefined): Promise<Profile> {
    if (auth.profileId) {
      const p = await s.db.browserProfile.findFirst({ where: { id: auth.profileId, deletedAt: null } });
      if (!p) throw Errors.notFound();
      if (idOrName && idOrName !== p.id && idOrName.toLowerCase() !== p.name.toLowerCase()) throw Errors.forbidden();
      return p;
    }
    if (idOrName) {
      const p = await findProfile(s, auth.userId, idOrName);
      if (!p) throw Errors.notFound();
      return p;
    }
    const all = await s.db.browserProfile.findMany({ where: { userId: auth.userId, deletedAt: null }, take: 2 });
    if (all.length === 1) return all[0]!;
    throw new AppError(
      "profile_required",
      all.length === 0 ? "You have no profiles yet. Call open_profile with a name and create: true." : "Pass `profile` (id or name).",
    );
  }

  function session(live: LiveProfile): BrowserSession {
    // The LiveProfile object carries currentPage, so focus survives across requests.
    const ctx = defaultContext(live.browser);
    return Object.defineProperties({ allowCidrs: s.cfg.RUNTIME_ALLOW_CIDRS } as unknown as BrowserSession, {
      context: { get: () => ctx },
      currentPage: { get: () => live.currentPage, set: (v) => (live.currentPage = v) },
    });
  }

  /**
   * Common wrapper: resolves the profile, enforces the takeover lock, marks the
   * profile working/idle, resets the idle timer and writes the ActionLog entry.
   */
  async function run(
    tool: string,
    args: Record<string, unknown>,
    opts: { needsLive: boolean },
    fn: (ctx: { profile: Profile; live?: LiveProfile }) => Promise<{ result: CallToolResult; summary: string; sensitive?: boolean }>,
  ): Promise<CallToolResult> {
    const started = Date.now();
    let profile: Profile | undefined;
    let outcome: { ok: boolean; summary: string; sensitive?: boolean } = { ok: false, summary: "" };
    try {
      profile = await resolveProfile(args.profile as string | undefined);
      let live: LiveProfile | undefined;
      if (opts.needsLive) {
        const current = await s.db.browserProfile.findUniqueOrThrow({ where: { id: profile.id } });
        if (current.status === "human_takeover") throw Errors.humanInControl();
        live = s.manager.getLive(profile.id);
        if (!live) throw Errors.notOpen();
        await s.manager.setStatus(profile.id, "working", null, { lastActionAt: new Date() });
        await installNetworkGuard(defaultContext(live.browser), s.cfg.RUNTIME_ALLOW_CIDRS);
      }
      const r = await fn({ profile, live });
      outcome = { ok: !r.result.isError, summary: r.summary, sensitive: r.sensitive };
      return r.result;
    } catch (e) {
      const code = e instanceof AppError || e instanceof ActionError ? e.code : "internal_error";
      const message = e instanceof AppError || e instanceof ActionError ? e.message : "Unexpected error while running the tool.";
      outcome = { ok: false, summary: code };
      return fail(code, message);
    } finally {
      if (profile) {
        if (opts.needsLive && s.manager.getLive(profile.id)) {
          // Back to idle unless a human took over (or the profile was paused) meanwhile.
          await s.db.browserProfile
            .updateMany({ where: { id: profile.id, status: "working" }, data: { status: "idle", lastActionAt: new Date() } })
            .then((r) => r.count && s.events.emit({ type: "profile.status", userId: profile!.userId, profileId: profile!.id, status: "idle" }))
            .catch(() => undefined);
        }
        await s.db.actionLog
          .create({
            data: {
              profileId: profile.id,
              apiKeyId: auth.apiKeyId,
              tool,
              args: redactArgs(tool, args, outcome.sensitive) as object,
              ok: outcome.ok,
              result: outcome.summary.slice(0, 500),
              durationMs: Date.now() - started,
            },
          })
          .catch(() => undefined);
        s.events.emit({ type: "action", userId: profile.userId, profileId: profile.id, tool, ok: outcome.ok, at: new Date().toISOString() });
      }
    }
  }

  // ---------------------------------------------------------------- lifecycle

  server.registerTool(
    "open_profile",
    {
      title: "Open profile",
      description:
        "Start or resume your persistent browser profile (cookies, logins and tabs are restored). Returns status and open tabs.",
      inputSchema: {
        ...profileArg,
        create: z.boolean().optional().describe("Create a profile with this name if it does not exist."),
      },
    },
    async (args) => {
      if (!auth.profileId && args.create && args.profile) {
        const existing = await findProfile(s, auth.userId, args.profile);
        if (!existing) await createProfile(s, auth.userId, args.profile);
      }
      return run("open_profile", args, { needsLive: false }, async ({ profile }) => {
        if (profile.status === "human_takeover" && s.manager.getLive(profile.id)) throw Errors.humanInControl();
        const live = await s.manager.open(profile.id);
        await installNetworkGuard(defaultContext(live.browser), s.cfg.RUNTIME_ALLOW_CIDRS);
        const t = await actions.tabs(session(live), { action: "list" });
        const balance = await s.ledger.balance(profile.userId);
        return {
          result: ok({ profile: { id: profile.id, name: profile.name }, status: "idle", tabs: t.tabs, creditMinutes: balance }),
          summary: `open (${t.tabs.length} tabs)`,
        };
      });
    },
  );

  server.registerTool(
    "close_profile",
    {
      title: "Close profile",
      description: "Save the profile (encrypted) and stop the browser. Billing stops. Logins persist for next open_profile.",
      inputSchema: { ...profileArg },
    },
    (args) =>
      run("close_profile", args, { needsLive: false }, async ({ profile }) => {
        const current = await s.db.browserProfile.findUniqueOrThrow({ where: { id: profile.id } });
        if (current.status === "human_takeover") throw Errors.humanInControl();
        await s.manager.pause(profile.id, "requested");
        return { result: ok({ status: "stopped", saved: true }), summary: "paused" };
      }),
  );

  // ---------------------------------------------------------------- browser actions

  server.registerTool(
    "navigate",
    {
      title: "Navigate",
      description: "Open a URL in the current tab. Private/internal addresses (localhost, 10.x, 192.168.x, metadata) are blocked.",
      inputSchema: { ...profileArg, url: z.string().max(4000) },
    },
    (args) =>
      run("navigate", args, { needsLive: true }, async ({ live }) => {
        const r = await actions.navigate(session(live!), args.url);
        return { result: ok(r), summary: `${r.status ?? ""} ${r.title}`.trim() };
      }),
  );

  server.registerTool(
    "click",
    {
      title: "Click",
      description: "Click an element by ref (from snapshot) or selector.",
      inputSchema: {
        ...profileArg,
        ...targetArgs,
        button: z.enum(["left", "right", "middle"]).optional(),
        doubleClick: z.boolean().optional(),
      },
    },
    (args) =>
      run("click", args, { needsLive: true }, async ({ live }) => {
        const r = await actions.click(session(live!), args);
        return { result: ok(r), summary: r.title };
      }),
  );

  server.registerTool(
    "type",
    {
      title: "Type",
      description:
        "Type text into an input by ref or selector. Replaces existing text unless clear=false. submit=true presses Enter. " +
        "Values typed into password/OTP/card fields (or with sensitive=true) are never logged.",
      inputSchema: {
        ...profileArg,
        ...targetArgs,
        text: z.string().max(10_000),
        submit: z.boolean().optional(),
        clear: z.boolean().optional(),
        sensitive: z.boolean().optional().describe("Mark the text as secret so it is redacted from logs."),
      },
    },
    (args) =>
      run("type", args, { needsLive: true }, async ({ live }) => {
        const r = await actions.type(session(live!), args);
        return { result: ok({ url: r.url, title: r.title, typed: true }), summary: "typed", sensitive: r.sensitive };
      }),
  );

  server.registerTool(
    "press_key",
    {
      title: "Press key",
      description: "Press a key or chord on the focused element, e.g. Enter, Tab, Escape, ArrowDown, Control+a.",
      inputSchema: { ...profileArg, key: z.string().max(40) },
    },
    (args) =>
      run("press_key", args, { needsLive: true }, async ({ live }) => {
        const r = await actions.pressKey(session(live!), args.key);
        return { result: ok(r), summary: args.key };
      }),
  );

  server.registerTool(
    "scroll",
    {
      title: "Scroll",
      description: "Scroll the page by an amount in pixels, or scroll an element (ref/selector) into view.",
      inputSchema: {
        ...profileArg,
        ...targetArgs,
        direction: z.enum(["up", "down", "left", "right"]).optional(),
        amount: z.number().int().min(1).max(10_000).optional(),
      },
    },
    (args) =>
      run("scroll", args, { needsLive: true }, async ({ live }) => {
        const r = await actions.scroll(session(live!), args);
        return { result: ok(r), summary: `y=${r.scroll.y}` };
      }),
  );

  server.registerTool(
    "snapshot",
    {
      title: "Snapshot",
      description:
        "Accessibility snapshot of the current tab: page text and structure with element refs like [ref=e12] to use in click/type. Prefer this over screenshot.",
      inputSchema: { ...profileArg },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      run("snapshot", args, { needsLive: true }, async ({ live }) => {
        const r = await actions.snapshot(session(live!));
        const header = `URL: ${r.url}\nTitle: ${r.title}\nTab: ${r.tab + 1}/${r.tabCount}${r.truncated ? "\n(snapshot truncated)" : ""}\n\n`;
        return { result: ok(header + r.snapshot), summary: `${r.snapshot.length} chars` };
      }),
  );

  server.registerTool(
    "screenshot",
    {
      title: "Screenshot",
      description: "JPEG image of the current tab's viewport (or full page).",
      inputSchema: { ...profileArg, fullPage: z.boolean().optional() },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      run("screenshot", args, { needsLive: true }, async ({ live }) => {
        const r = await actions.screenshot(session(live!), args);
        return { result: ok({ url: r.url, title: r.title }, { data: r.data, mimeType: r.mimeType }), summary: "image" };
      }),
  );

  server.registerTool(
    "tabs",
    {
      title: "Tabs",
      description: "List, open (optionally with url), switch to, or close tabs. Actions apply to the active tab afterwards.",
      inputSchema: {
        ...profileArg,
        action: z.enum(["list", "new", "switch", "close"]),
        index: z.number().int().min(0).optional(),
        url: z.string().max(4000).optional(),
      },
    },
    (args) =>
      run("tabs", args, { needsLive: true }, async ({ live }) => {
        const r = await actions.tabs(session(live!), args);
        return { result: ok(r), summary: `${args.action}: ${r.tabs.length} tabs` };
      }),
  );

  server.registerTool(
    "wait_for",
    {
      title: "Wait for",
      description: "Wait until text appears, text disappears, a selector is visible, or a number of seconds (max 30).",
      inputSchema: {
        ...profileArg,
        text: z.string().max(500).optional(),
        textGone: z.string().max(500).optional(),
        selector: z.string().max(500).optional(),
        seconds: z.number().min(0).max(30).optional(),
      },
    },
    (args) =>
      run("wait_for", args, { needsLive: true }, async ({ live }) => {
        const r = await actions.waitFor(session(live!), args);
        return { result: ok(r), summary: "done" };
      }),
  );

  // ---------------------------------------------------------------- humans

  server.registerTool(
    "request_human",
    {
      title: "Request human",
      description:
        "Ask a human to take over the browser, e.g. for a first login, 2FA or a captcha. The dashboard is notified and your tools " +
        "return human_in_control until the human hands back. Then take a new snapshot.",
      inputSchema: { ...profileArg, reason: z.string().min(3).max(500) },
    },
    (args) =>
      run("request_human", args, { needsLive: false }, async ({ profile }) => {
        if (!s.manager.getLive(profile.id)) throw Errors.notOpen();
        const req = await requestHuman(s, profile.id, args.reason);
        return {
          result: ok({
            requestId: req.id,
            status: "human_takeover",
            message: "A human has been asked to take over. Wait (e.g. wait_for seconds=30) and retry; tools fail with human_in_control until they hand back.",
            dashboard: `${s.cfg.PUBLIC_DASHBOARD_URL}/profiles/${profile.id}`,
          }),
          summary: "requested",
        };
      }),
  );

  return server;
}
