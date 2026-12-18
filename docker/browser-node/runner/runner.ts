// Pawser browser runner. Runs as an unprivileged user inside the browser container.
//
//  * starts Xvfb (:99, unix socket only), x11vnc (unix socket only) and headful Chromium
//  * Chromium is driven over --remote-debugging-pipe, so it opens no TCP debug port
//    that a page could reach; this process bridges the pipe to a WebSocket (/cdp)
//  * bridges the VNC unix socket to a WebSocket (/vnc) for noVNC (websockify role)
//  * every endpoint except /healthz requires the per-container token
//  * POST /shutdown and SIGTERM close Chromium gracefully so cookies, localStorage
//    and the session (open tabs) are flushed to /profile before the container stops
//
// This file is executed directly by Node's built-in TypeScript type stripping.

import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage } from "node:http";
import { connect } from "node:net";
import { timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { chromium } from "playwright-core";
import { WebSocketServer, WebSocket } from "ws";

const TOKEN = process.env.PAWSER_TOKEN ?? "";
const PORT = Number(process.env.PAWSER_PORT ?? 8080);
const [W, H] = (process.env.PAWSER_SCREEN ?? "1280x800").split("x").map(Number) as [number, number];
const PROFILE_DIR = "/profile/data";
const DISPLAY = ":99";
const VNC_SOCK = "/tmp/pawser-vnc.sock";

if (TOKEN.length < 32) {
  console.error("[runner] PAWSER_TOKEN missing or too short");
  process.exit(2);
}
// The token is only needed by this process; keep it out of children's environment.
delete process.env.PAWSER_TOKEN;

const log = (...a: unknown[]) => console.log("[runner]", ...a);

function checkToken(req: IncomingMessage): boolean {
  const url = new URL(req.url ?? "/", "http://x");
  const given = (req.headers["x-pawser-token"] as string | undefined) ?? url.searchParams.get("token") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---------------------------------------------------------------- processes

function startProcess(cmd: string, args: string[], extraEnv: Record<string, string> = {}): ChildProcess {
  const p = spawn(cmd, args, { env: { ...process.env, ...extraEnv }, stdio: ["ignore", "inherit", "inherit"] });
  p.on("exit", (code, sig) => log(`${cmd} exited`, code, sig));
  return p;
}

async function waitFor(check: () => boolean, ms: number, what: string): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

rmSync("/tmp/.X99-lock", { force: true });
const xvfb = startProcess("Xvfb", [DISPLAY, "-screen", "0", `${W}x${H}x24`, "-nolisten", "tcp", "-nolisten", "local"]);
await waitFor(() => existsSync("/tmp/.X11-unix/X99"), 10_000, "Xvfb");

rmSync(VNC_SOCK, { force: true });
// x11vnc: unix socket only (-rfbport 0), shared so dashboard viewers can co-exist.
// No VNC password: the socket is reachable only through this process, which checks the token.
const x11vnc = startProcess("x11vnc", [
  "-display", DISPLAY, "-rfbport", "0", "-unixsock", VNC_SOCK, "-forever", "-shared",
  "-nopw", "-quiet", "-noxdamage", "-ncache", "0",
  // Use XKEYBOARD for keysym→keycode mapping (Xvfb has no real keyboard; without it typed text can be lost).
  "-xkb",
]);
await waitFor(() => existsSync(VNC_SOCK), 10_000, "x11vnc");

mkdirSync(PROFILE_DIR, { recursive: true });
// A crashed session leaves this lock behind and Chromium refuses to start.
for (const f of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) rmSync(`${PROFILE_DIR}/${f}`, { force: true });

const chromeArgs = [
  `--user-data-dir=${PROFILE_DIR}`,
  "--remote-debugging-pipe",
  // The container (non-root, no capabilities, seccomp, firewall) is the sandbox
  // boundary; Chromium's own sandbox needs user namespaces Docker denies by default.
  "--no-sandbox",
  "--no-first-run",
  "--no-default-browser-check",
  "--restore-last-session",
  "--hide-crash-restore-bubble",
  // Suppresses the "unsupported command-line flag" and automation info bars.
  "--test-type",
  "--password-store=basic",
  "--disable-dev-shm-usage",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-features=Translate,MediaRouter,OptimizationHints",
  "--window-position=0,0",
  `--window-size=${W},${H}`,
  "--start-maximized",
  "--lang=en-US",
];

// stdio: fd3 = our writes (CDP commands), fd4 = our reads (CDP responses/events).
const chrome = spawn(chromium.executablePath(), chromeArgs, {
  env: { ...process.env, DISPLAY },
  // Chromium is very chatty on stderr (dbus, GPU); only show it when debugging.
  stdio: ["ignore", "ignore", process.env.PAWSER_DEBUG ? "inherit" : "ignore", "pipe", "pipe"],
});
const toChrome = chrome.stdio[3] as Writable;
const fromChrome = chrome.stdio[4] as Readable;
let chromeAlive = true;
let shuttingDown = false;

chrome.on("exit", (code, sig) => {
  chromeAlive = false;
  log("chromium exited", code, sig);
  if (!shuttingDown) {
    // Unexpected exit: let the container stop so the control plane notices.
    void shutdown(1);
  }
});

// ---------------------------------------------------------------- CDP pipe

type PipeListener = (msg: string) => void;
let cdpClient: PipeListener | null = null;
const internalWaiters = new Map<number, (msg: unknown) => void>();
// Ids above this are reserved for the runner's own commands (Browser.close).
const INTERNAL_ID_BASE = 2_000_000_000;
let internalId = INTERNAL_ID_BASE;

let pending = "";
fromChrome.setEncoding("utf8");
fromChrome.on("data", (chunk: string) => {
  pending += chunk;
  let idx: number;
  while ((idx = pending.indexOf("\0")) !== -1) {
    const msg = pending.slice(0, idx);
    pending = pending.slice(idx + 1);
    const m = /^\{"id":(\d+),/.exec(msg);
    const id = m ? Number(m[1]) : NaN;
    if (id >= INTERNAL_ID_BASE) {
      internalWaiters.get(id)?.(JSON.parse(msg));
      internalWaiters.delete(id);
      continue;
    }
    cdpClient?.(msg);
  }
});

function sendToChrome(msg: string): void {
  if (chromeAlive) toChrome.write(msg + "\0");
}

function internalCommand(method: string, params: object = {}): Promise<unknown> {
  const id = ++internalId;
  return new Promise((resolve) => {
    internalWaiters.set(id, resolve);
    sendToChrome(JSON.stringify({ id, method, params }));
  });
}

// ---------------------------------------------------------------- readiness

/**
 * Ready once Chromium answers over the pipe and its startup tabs (new tab or
 * restored session) exist. Connecting a controller while Chromium is still
 * creating its first targets can leave Playwright waiting on a half-attached page.
 */
let ready = false;
void (async () => {
  const until = Date.now() + 30_000;
  while (Date.now() < until && chromeAlive) {
    const res = (await Promise.race([
      internalCommand("Target.getTargets"),
      new Promise((r) => setTimeout(() => r(null), 1000)),
    ])) as { result?: { targetInfos?: { type: string; url: string }[] } } | null;
    const pages = res?.result?.targetInfos?.filter((t) => t.type === "page") ?? [];
    if (pages.length > 0 && pages.every((t) => t.url !== "")) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  // Give a restored session a moment to finish opening its tabs.
  await new Promise((r) => setTimeout(r, 750));
  ready = true;
  log("browser ready");
})();

// ---------------------------------------------------------------- shutdown

async function closeChromeGracefully(): Promise<void> {
  if (!chromeAlive) return;
  const exited = new Promise<void>((r) => chrome.once("exit", () => r()));
  // Browser.close lets Chromium persist cookies, storage and the session file.
  void internalCommand("Browser.close");
  const timedOut = await Promise.race([exited.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 15_000))]);
  if (timedOut && chromeAlive) {
    log("Browser.close timed out, sending SIGTERM");
    chrome.kill("SIGTERM");
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5_000))]);
    if (chromeAlive) chrome.kill("SIGKILL");
  }
}

async function shutdown(code: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  await closeChromeGracefully();
  x11vnc.kill("SIGTERM");
  xvfb.kill("SIGTERM");
  server.close();
  setTimeout(() => process.exit(code), 200);
}

process.on("SIGTERM", () => void shutdown(0));
process.on("SIGINT", () => void shutdown(0));

// ---------------------------------------------------------------- HTTP / WS

const server = createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  if (req.method === "GET" && path === "/healthz") {
    const ok = chromeAlive && ready && !shuttingDown;
    res.writeHead(ok ? 200 : 503, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok, ready, shuttingDown }));
    return;
  }
  if (!checkToken(req)) {
    res.writeHead(401).end();
    return;
  }
  if (req.method === "POST" && path === "/shutdown") {
    shuttingDown = true;
    await closeChromeGracefully();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    // Leave the container running briefly so the caller can copy /profile; the
    // runtime stops it afterwards.
    return;
  }
  res.writeHead(404).end();
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 * 1024 });

server.on("upgrade", (req, socket, head) => {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  if (!checkToken(req) || (path !== "/cdp" && path !== "/vnc")) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => (path === "/cdp" ? handleCdp(ws) : handleVnc(ws)));
});

let currentCdpSocket: WebSocket | null = null;
function handleCdp(ws: WebSocket): void {
  if (!chromeAlive || shuttingDown) {
    ws.close(1013, "browser not running");
    return;
  }
  // One controller at a time: a new control-plane connection replaces the old one.
  currentCdpSocket?.close(4000, "replaced");
  currentCdpSocket = ws;
  cdpClient = (msg) => ws.readyState === WebSocket.OPEN && ws.send(msg);
  ws.on("message", (data) => sendToChrome(data.toString()));
  ws.on("close", () => {
    if (currentCdpSocket === ws) {
      currentCdpSocket = null;
      cdpClient = null;
    }
  });
}

function handleVnc(ws: WebSocket): void {
  const sock = connect(VNC_SOCK);
  sock.on("data", (d) => ws.readyState === WebSocket.OPEN && ws.send(d));
  sock.on("close", () => ws.close());
  sock.on("error", () => ws.close());
  ws.on("message", (d) => sock.write(d as Buffer));
  ws.on("close", () => sock.destroy());
}

server.listen(PORT, "0.0.0.0", () => log(`listening on :${PORT}`));
