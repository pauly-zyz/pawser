import type { BrowserContext, Locator, Page } from "playwright-core";
import { checkNavigableUrl } from "@pawser/shared";

/**
 * Browser actions used by the MCP tools. Each action works on a
 * `BrowserSession`: the persistent context plus the tab the agent is focused on.
 */
export interface BrowserSession {
  context: BrowserContext;
  currentPage: Page | null;
  /** Development-only CIDRs exempt from the private-network block. */
  allowCidrs?: readonly string[];
}

export class ActionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "ActionError";
  }
}

const NAV_TIMEOUT = 30_000;
const ACTION_TIMEOUT = 10_000;
const MAX_SNAPSHOT_CHARS = 60_000;

/** Installs the private-network guard on a context (idempotent). */
export async function installNetworkGuard(context: BrowserContext, allowCidrs: readonly string[] = []): Promise<void> {
  const marked = context as BrowserContext & { __pawserGuard?: boolean };
  if (marked.__pawserGuard) return;
  marked.__pawserGuard = true;
  // Requests issued by pages (navigations, subresources, fetch/XHR) to private
  // hosts are aborted here with a clear error; the container firewall is the
  // authoritative block and also catches DNS-based tricks.
  await context.route(
    (url) => url.protocol === "http:" || url.protocol === "https:" || url.protocol === "ws:" || url.protocol === "wss:",
    async (route) => {
      const check = checkNavigableUrl(route.request().url().replace(/^ws/, "http"), allowCidrs);
      if (!check.ok) return route.abort("blockedbyclient");
      return route.fallback();
    },
  );
}

export async function currentPage(s: BrowserSession): Promise<Page> {
  if (s.currentPage && !s.currentPage.isClosed()) return s.currentPage;
  const pages = s.context.pages();
  s.currentPage = pages[pages.length - 1] ?? (await s.context.newPage());
  return s.currentPage;
}

async function pageInfo(page: Page) {
  return { url: page.url(), title: await page.title().catch(() => "") };
}

// ------------------------------------------------------------------ navigation

export async function navigate(s: BrowserSession, url: string) {
  const check = checkNavigableUrl(url, s.allowCidrs);
  if (!check.ok) {
    throw new ActionError(
      check.reason === "private_network_blocked" ? "private_network_blocked" : "url_not_allowed",
      check.reason === "private_network_blocked"
        ? "Access to localhost, private and internal networks is blocked."
        : `URL not allowed (${check.reason}). Use http(s) URLs.`,
    );
  }
  const page = await currentPage(s);
  try {
    const res = await page.goto(check.url.toString(), { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT });
    return { ...(await pageInfo(page)), status: res?.status() ?? null };
  } catch (e) {
    const msg = (e as Error).message;
    if (/ERR_BLOCKED_BY_CLIENT|ERR_BLOCKED_BY_ADMINISTRATOR|ERR_CONNECTION_REFUSED/.test(msg) && !checkNavigableUrl(url, s.allowCidrs).ok) {
      throw new ActionError("private_network_blocked", "Access to localhost, private and internal networks is blocked.");
    }
    throw new ActionError("navigation_failed", msg.split("\n")[0] ?? msg);
  }
}

// ------------------------------------------------------------------ element targeting

export interface Target {
  /** Element ref from the latest snapshot, e.g. "e12". Preferred. */
  ref?: string;
  /** CSS or Playwright selector. */
  selector?: string;
}

function locate(page: Page, t: Target): Locator {
  if (t.ref) {
    if (!/^[a-z]?\d+$|^f\d+e\d+$/.test(t.ref)) throw new ActionError("invalid_ref", `invalid ref "${t.ref}"`);
    return page.getByRef(t.ref);
  }
  if (t.selector) return page.locator(t.selector).first();
  throw new ActionError("missing_target", "Pass either `ref` (from snapshot) or `selector`.");
}

async function withTarget<T>(page: Page, t: Target, fn: (l: Locator) => Promise<T>): Promise<T> {
  const l = locate(page, t);
  try {
    return await fn(l);
  } catch (e) {
    const msg = (e as Error).message.split("\n")[0] ?? "";
    if (/Timeout/.test(msg)) {
      throw new ActionError("element_not_found", `Element ${t.ref ? `ref=${t.ref}` : t.selector} not found or not actionable. Take a new snapshot.`);
    }
    throw new ActionError("action_failed", msg);
  }
}

/** Whether a form field holds secrets (password, one-time code, card data...). */
export async function isSensitiveField(l: Locator): Promise<boolean> {
  return l
    .evaluate((el) => {
      const e = el as HTMLInputElement;
      const attrs = [e.type, e.name, e.id, e.autocomplete, e.getAttribute("aria-label"), e.placeholder]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (e.type === "password") return true;
      return /pass|secret|token|otp|one-time-code|2fa|mfa|totp|pin\b|cvv|cvc|cc-|card|iban|ssn|security.?code|api.?key/.test(attrs);
    })
    .catch(() => false);
}

export async function click(s: BrowserSession, t: Target & { button?: "left" | "right" | "middle"; doubleClick?: boolean }) {
  const page = await currentPage(s);
  await withTarget(page, t, (l) =>
    t.doubleClick ? l.dblclick({ timeout: ACTION_TIMEOUT, button: t.button }) : l.click({ timeout: ACTION_TIMEOUT, button: t.button }),
  );
  await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
  return pageInfo(page);
}

export async function type(s: BrowserSession, t: Target & { text: string; submit?: boolean; clear?: boolean }) {
  const page = await currentPage(s);
  const sensitive = await withTarget(page, t, async (l) => {
    const secret = await isSensitiveField(l);
    if (t.clear !== false) await l.fill(t.text, { timeout: ACTION_TIMEOUT });
    else await l.pressSequentially(t.text, { timeout: ACTION_TIMEOUT });
    if (t.submit) await l.press("Enter", { timeout: ACTION_TIMEOUT });
    return secret;
  });
  if (t.submit) await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
  return { ...(await pageInfo(page)), sensitive };
}

const KEY_RE = /^((Control|Shift|Alt|Meta|ControlOrMeta)\+)*([A-Za-z0-9]|F\d{1,2}|Enter|Tab|Escape|Backspace|Delete|Space|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|Insert)$/;

export async function pressKey(s: BrowserSession, key: string) {
  if (!KEY_RE.test(key)) throw new ActionError("invalid_key", `Unsupported key "${key}". Examples: Enter, Tab, Escape, ArrowDown, Control+a`);
  const page = await currentPage(s);
  await page.keyboard.press(key === "Space" ? " " : key);
  return pageInfo(page);
}

export async function scroll(s: BrowserSession, o: { direction?: "up" | "down" | "left" | "right"; amount?: number } & Target) {
  const page = await currentPage(s);
  if (o.ref || o.selector) {
    await withTarget(page, o, (l) => l.scrollIntoViewIfNeeded({ timeout: ACTION_TIMEOUT }));
  } else {
    const amount = Math.min(Math.max(o.amount ?? 600, 1), 10_000);
    const dir = o.direction ?? "down";
    const dx = dir === "left" ? -amount : dir === "right" ? amount : 0;
    const dy = dir === "up" ? -amount : dir === "down" ? amount : 0;
    await page.mouse.wheel(dx, dy);
    await page.waitForTimeout(250);
  }
  const pos = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY, height: document.documentElement.scrollHeight }));
  return { ...(await pageInfo(page)), scroll: pos };
}

// ------------------------------------------------------------------ observation

export async function snapshot(s: BrowserSession) {
  const page = await currentPage(s);
  let tree = await page.ariaSnapshot({ mode: "ai", timeout: 15_000 });
  let truncated = false;
  if (tree.length > MAX_SNAPSHOT_CHARS) {
    tree = tree.slice(0, MAX_SNAPSHOT_CHARS);
    truncated = true;
  }
  const tabs = s.context.pages();
  return {
    ...(await pageInfo(page)),
    tab: tabs.indexOf(page),
    tabCount: tabs.length,
    snapshot: tree,
    truncated,
  };
}

export async function screenshot(s: BrowserSession, o: { fullPage?: boolean } = {}) {
  const page = await currentPage(s);
  const buf = await page.screenshot({ type: "jpeg", quality: 70, fullPage: o.fullPage ?? false, timeout: 15_000 });
  return { ...(await pageInfo(page)), data: buf.toString("base64"), mimeType: "image/jpeg" };
}

// ------------------------------------------------------------------ tabs

export async function tabs(s: BrowserSession, o: { action: "list" | "new" | "switch" | "close"; index?: number; url?: string }) {
  const list = () => s.context.pages();
  switch (o.action) {
    case "list":
      break;
    case "new": {
      const page = await s.context.newPage();
      s.currentPage = page;
      if (o.url) await navigate(s, o.url);
      break;
    }
    case "switch": {
      const page = list()[o.index ?? -1];
      if (!page) throw new ActionError("tab_not_found", `No tab at index ${o.index}`);
      s.currentPage = page;
      await page.bringToFront();
      break;
    }
    case "close": {
      const page = o.index === undefined ? await currentPage(s) : list()[o.index];
      if (!page) throw new ActionError("tab_not_found", `No tab at index ${o.index}`);
      if (list().length === 1) await s.context.newPage(); // keep the window open
      await page.close();
      if (s.currentPage === page) s.currentPage = null;
      await currentPage(s);
      break;
    }
  }
  const current = await currentPage(s);
  return {
    tabs: await Promise.all(
      list().map(async (p, i) => ({ index: i, url: p.url(), title: await p.title().catch(() => ""), active: p === current })),
    ),
  };
}

export async function waitFor(s: BrowserSession, o: { text?: string; textGone?: string; selector?: string; seconds?: number }) {
  const page = await currentPage(s);
  const timeout = 30_000;
  try {
    if (o.text) await page.getByText(o.text).first().waitFor({ state: "visible", timeout });
    else if (o.textGone) await page.getByText(o.textGone).first().waitFor({ state: "hidden", timeout });
    else if (o.selector) await page.locator(o.selector).first().waitFor({ state: "visible", timeout });
    else await page.waitForTimeout(Math.min(Math.max(o.seconds ?? 1, 0), 30) * 1000);
  } catch {
    throw new ActionError("wait_timeout", "Condition not met within 30 seconds.");
  }
  return pageInfo(page);
}
