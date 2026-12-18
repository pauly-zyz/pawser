import { chromium, type Browser, type BrowserContext } from "playwright-core";
import type { RuntimeEndpointsLike } from "./types.ts";

/** Connects Playwright to the Chromium inside a runtime instance over the runner's CDP bridge. */
export async function connectBrowser(endpoints: RuntimeEndpointsLike, timeoutMs = 15_000): Promise<Browser> {
  return chromium.connectOverCDP(endpoints.cdpWsUrl, {
    headers: { "x-pawser-token": endpoints.token },
    timeout: timeoutMs,
  });
}

/** The persistent (user-data-dir) context. connectOverCDP exposes it as the first context. */
export function defaultContext(browser: Browser): BrowserContext {
  const ctx = browser.contexts()[0];
  if (!ctx) throw new Error("browser has no default context");
  return ctx;
}
