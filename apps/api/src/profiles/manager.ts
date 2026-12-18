import type { Browser, Page } from "playwright-core";
import { connectBrowser, defaultContext } from "@pawser/browser";
import type { Runtime, RuntimeInstance } from "@pawser/runtime";
import { ACTIVE_STATUSES, checkNavigableUrl, type ProfileStatus, type ResourceLimits } from "@pawser/shared";
import type { Db } from "../db.ts";
import { AppError, Errors } from "../errors.ts";
import type { EventBus } from "../events.ts";
import { decryptArchive, encryptArchive, unwrapKey } from "../storage/crypto.ts";
import { packProfile, unpackProfile } from "../storage/archive.ts";
import type { ObjectStore } from "../storage/s3.ts";
import { KeyedMutex } from "../util/mutex.ts";

export interface ProfileManagerOptions {
  db: Db;
  runtime: Runtime;
  store: ObjectStore;
  events: EventBus;
  masterKey: Buffer;
  limits: ResourceLimits;
  maxActivePerUser: number;
  idleTimeoutMs: number;
  /** Idle timeout while a human has control (input on the live view counts as activity). */
  takeoverIdleTimeoutMs: number;
  maxArchiveBytes: number;
  /** Development-only CIDRs exempt from the private-network block. */
  allowCidrs?: readonly string[];
  /** Returns false when the user may not start a browser (no credits). */
  canStart: (userId: string) => Promise<boolean>;
  /** Called after a runtime session ended (final metering). */
  onSessionEnded?: (sessionId: string) => Promise<void>;
  log?: { info: (o: object, msg?: string) => void; error: (o: object, msg?: string) => void };
}

/** A running profile as seen by the control plane. */
export interface LiveProfile {
  profileId: string;
  userId: string;
  instance: RuntimeInstance;
  browser: Browser;
  runtimeSessionId: string;
  /** Page the agent's tools act on. */
  currentPage: Page | null;
}

const ACTIVE = ACTIVE_STATUSES as ProfileStatus[];

export class ProfileManager {
  private readonly o: ProfileManagerOptions;
  private readonly live = new Map<string, LiveProfile>();
  private readonly mutex = new KeyedMutex();
  private reaper?: NodeJS.Timeout;

  constructor(opts: ProfileManagerOptions) {
    this.o = opts;
  }

  // ------------------------------------------------------------------ queries

  getLive(profileId: string): LiveProfile | undefined {
    return this.live.get(profileId);
  }

  liveCount(): number {
    return this.live.size;
  }

  // ------------------------------------------------------------------ status

  async setStatus(profileId: string, status: ProfileStatus, message: string | null = null, extra: object = {}) {
    const p = await this.o.db.browserProfile.update({
      where: { id: profileId },
      data: { status, statusMessage: message, ...extra },
      select: { userId: true },
    });
    this.o.events.emit({ type: "profile.status", userId: p.userId, profileId, status, message });
  }

  /** Records agent or human activity; resets the idle timer. */
  async touch(profileId: string): Promise<void> {
    await this.o.db.browserProfile.update({ where: { id: profileId }, data: { lastActionAt: new Date() } });
  }

  // ------------------------------------------------------------------ open / resume

  /** Starts (or resumes) a profile. Idempotent: returns the live profile when already running. */
  open(profileId: string): Promise<LiveProfile> {
    const existing = this.live.get(profileId);
    if (existing) return Promise.resolve(existing);
    return this.mutex.run(profileId, () => this.openLocked(profileId));
  }

  private async openLocked(profileId: string): Promise<LiveProfile> {
    const already = this.live.get(profileId);
    if (already) return already;

    const { db, runtime } = this.o;
    const profile = await db.browserProfile.findFirst({ where: { id: profileId, deletedAt: null } });
    if (!profile) throw Errors.notFound();

    const active = await db.browserProfile.count({
      where: { userId: profile.userId, deletedAt: null, status: { in: ACTIVE }, id: { not: profileId } },
    });
    if (active >= this.o.maxActivePerUser) throw Errors.tooManyActive(this.o.maxActivePerUser);
    if (!(await this.o.canStart(profile.userId))) throw Errors.insufficientCredits();

    await this.setStatus(profileId, "starting");
    let instance: RuntimeInstance | undefined;
    try {
      let restore;
      if (profile.archiveKey) {
        const dek = unwrapKey(this.o.masterKey, profile.wrappedKey, profileId);
        const blob = await this.o.store.get(profile.archiveKey);
        // Fully decrypted (and authenticated) before anything reaches the container.
        restore = unpackProfile(decryptArchive(dek, blob, profileId));
      }
      instance = await runtime.start({ profileId, userId: profile.userId, limits: this.o.limits, restore });
      const browser = await connectBrowser(instance.endpoints);
      const session = await db.runtimeSession.create({ data: { profileId, userId: profile.userId } });

      const live: LiveProfile = {
        profileId,
        userId: profile.userId,
        instance,
        browser,
        runtimeSessionId: session.id,
        currentPage: null,
      };
      this.live.set(profileId, live);
      browser.on("disconnected", () => void this.onDisconnected(profileId, browser));

      await this.restoreTabsFallback(live, profile.lastTabs);
      await this.setStatus(profileId, "idle", null, { lastStartedAt: new Date(), lastActionAt: new Date(), takeoverAt: null });
      this.o.log?.info({ profileId }, "profile opened");
      return live;
    } catch (e) {
      this.live.delete(profileId);
      if (instance) await runtime.stop(profileId).catch(() => undefined);
      const err = e instanceof AppError ? e : new AppError("start_failed", `Could not start the browser: ${(e as Error).message}`, 500);
      await this.setStatus(profileId, "error", err.message.slice(0, 500));
      throw err;
    }
  }

  /**
   * Chromium restores the last session itself (--restore-last-session). If it
   * did not (e.g. after a crash), reopen the URLs saved at the last pause.
   */
  private async restoreTabsFallback(live: LiveProfile, lastTabs: unknown): Promise<void> {
    const ctx = defaultContext(live.browser);
    const saved = Array.isArray(lastTabs) ? lastTabs.filter((u): u is string => typeof u === "string") : [];
    const deadline = Date.now() + (saved.length ? 5_000 : 500);
    const restored = () => ctx.pages().filter((p) => !isBlankUrl(p.url()));
    while (Date.now() < deadline && restored().length < saved.length) await sleep(250);
    if (saved.length && restored().length === 0) {
      for (const url of saved) {
        if (!checkNavigableUrl(url, this.o.allowCidrs).ok) continue;
        const page = await ctx.newPage();
        await page.goto(url, { timeout: 15_000 }).catch(() => undefined);
      }
      for (const p of ctx.pages()) if (isBlankUrl(p.url()) && ctx.pages().length > 1) await p.close().catch(() => undefined);
    }
    const pages = ctx.pages();
    live.currentPage = pages[pages.length - 1] ?? null;
  }

  // ------------------------------------------------------------------ pause

  /** Flushes the profile, encrypts and uploads it, then destroys the container. */
  pause(profileId: string, reason = "requested"): Promise<void> {
    return this.mutex.run(profileId, () => this.pauseLocked(profileId, reason));
  }

  private async pauseLocked(profileId: string, reason: string): Promise<void> {
    const { db, runtime, store } = this.o;
    const live = this.live.get(profileId);
    const profile = await db.browserProfile.findUnique({ where: { id: profileId } });
    if (!profile) throw Errors.notFound();
    if (!live && !ACTIVE.includes(profile.status as ProfileStatus)) return;

    await this.setStatus(profileId, "pausing", reason);
    let tabs: string[] = [];
    if (live) {
      try {
        tabs = defaultContext(live.browser)
          .pages()
          .map((p) => p.url())
          .filter((u) => !isBlankUrl(u));
      } catch {
        // Browser already gone; keep the previous tab list.
        tabs = Array.isArray(profile.lastTabs) ? (profile.lastTabs as string[]) : [];
      }
      // Do not await browser.close() here: over a CDP connection it can wait
      // forever. The runner closes Chromium gracefully during runtime.stop().
      live.browser.removeAllListeners("disconnected");
    }

    let newKey: string | null = null;
    let bytes = 0;
    try {
      await runtime.stop(profileId, {
        save: async (archive) => {
          const packed = await packProfile(archive, this.o.maxArchiveBytes);
          const dek = unwrapKey(this.o.masterKey, profile.wrappedKey, profileId);
          const blob = encryptArchive(dek, packed, profileId);
          newKey = `profiles/${profileId}/${Date.now()}.pwsr`;
          await store.put(newKey, blob);
          bytes = blob.length;
        },
      });
    } catch (e) {
      this.o.log?.error({ profileId, err: String(e) }, "saving profile failed; keeping previous archive");
      newKey = null;
    } finally {
      this.live.delete(profileId);
      if (live) void Promise.race([live.browser.close(), sleep(2_000)]).catch(() => undefined);
      if (live) await this.endSession(live.runtimeSessionId, reason);
      else await this.endOpenSessions(profileId, reason);
    }

    const data: Record<string, unknown> = { lastPausedAt: new Date(), takeoverAt: null };
    if (newKey) {
      data.archiveKey = newKey;
      data.archiveBytes = bytes;
      data.lastTabs = tabs;
    }
    await this.setStatus(profileId, "stopped", reason === "requested" ? null : reason, data);
    await db.humanRequest.updateMany({ where: { profileId, status: "open" }, data: { status: "cancelled", resolvedAt: new Date() } });
    if (newKey && profile.archiveKey && profile.archiveKey !== newKey) {
      await store.delete(profile.archiveKey).catch(() => undefined);
    }
    this.o.log?.info({ profileId, reason, bytes }, "profile paused");
  }

  private async endSession(id: string, reason: string) {
    await this.o.db.runtimeSession.updateMany({ where: { id, endedAt: null }, data: { endedAt: new Date(), endReason: reason } });
    await this.o.onSessionEnded?.(id).catch(() => undefined);
  }

  private async endOpenSessions(profileId: string, reason: string) {
    const open = await this.o.db.runtimeSession.findMany({ where: { profileId, endedAt: null }, select: { id: true } });
    for (const { id } of open) await this.endSession(id, reason);
  }

  private async onDisconnected(profileId: string, browser: Browser) {
    const live = this.live.get(profileId);
    if (!live || live.browser !== browser) return;
    this.o.log?.error({ profileId }, "browser disconnected unexpectedly");
    await this.mutex.run(profileId, async () => {
      if (this.live.get(profileId)?.browser !== browser) return;
      this.live.delete(profileId);
      await this.endSession(live.runtimeSessionId, "crashed");
      await this.o.runtime.stop(profileId).catch(() => undefined);
      await this.setStatus(profileId, "error", "The browser stopped unexpectedly. Open the profile again to resume from the last save.");
    });
  }

  /** Deletes a profile, its container and its stored archive. */
  async delete(profileId: string): Promise<void> {
    await this.mutex.run(profileId, async () => {
      const live = this.live.get(profileId);
      if (live) {
        live.browser.removeAllListeners("disconnected");
        this.live.delete(profileId);
        await this.endSession(live.runtimeSessionId, "deleted");
      }
      await this.o.runtime.stop(profileId).catch(() => undefined);
      const p = await this.o.db.browserProfile.update({
        where: { id: profileId },
        data: { deletedAt: new Date(), status: "stopped", archiveKey: null },
      });
      if (p.archiveKey) await this.o.store.delete(p.archiveKey).catch(() => undefined);
      await this.o.db.apiKey.updateMany({ where: { profileId, revokedAt: null }, data: { revokedAt: new Date() } });
    });
  }

  // ------------------------------------------------------------------ background work

  /** Pauses profiles that have been idle for too long. Returns the ids paused. */
  async reapIdle(now = new Date()): Promise<string[]> {
    const agentCutoff = new Date(now.getTime() - this.o.idleTimeoutMs);
    const humanCutoff = new Date(now.getTime() - this.o.takeoverIdleTimeoutMs);
    const idle = await this.o.db.browserProfile.findMany({
      where: {
        deletedAt: null,
        OR: [
          { status: { in: ["idle", "working"] }, lastActionAt: { lt: agentCutoff } },
          { status: "human_takeover", lastActionAt: { lt: humanCutoff } },
        ],
      },
      select: { id: true },
    });
    const paused: string[] = [];
    for (const { id } of idle) {
      if (!this.live.has(id)) continue;
      try {
        await this.pause(id, "idle_timeout");
        paused.push(id);
      } catch (e) {
        this.o.log?.error({ profileId: id, err: String(e) }, "idle pause failed");
      }
    }
    return paused;
  }

  /**
   * Brings the database in line with reality after an API restart: re-attaches
   * to containers that are still running and marks the rest as stopped.
   */
  async reconcile(): Promise<void> {
    const running = await this.o.runtime.list();
    const runningIds = new Set(running.map((r) => r.profileId));
    for (const inst of running) {
      const profile = await this.o.db.browserProfile.findFirst({ where: { id: inst.profileId, deletedAt: null } });
      if (!profile) {
        await this.o.runtime.stop(inst.profileId).catch(() => undefined);
        continue;
      }
      try {
        const browser = await connectBrowser(inst.endpoints);
        await this.endOpenSessions(inst.profileId, "api_restart");
        const session = await this.o.db.runtimeSession.create({ data: { profileId: inst.profileId, userId: profile.userId } });
        const pages = defaultContext(browser).pages();
        this.live.set(inst.profileId, {
          profileId: inst.profileId,
          userId: profile.userId,
          instance: inst,
          browser,
          runtimeSessionId: session.id,
          currentPage: pages[pages.length - 1] ?? null,
        });
        browser.on("disconnected", () => void this.onDisconnected(inst.profileId, browser));
        if (!ACTIVE.includes(profile.status as ProfileStatus) || profile.status === "starting" || profile.status === "pausing") {
          await this.setStatus(inst.profileId, profile.takeoverAt ? "human_takeover" : "idle");
        }
      } catch {
        await this.o.runtime.stop(inst.profileId).catch(() => undefined);
      }
    }
    const stale = await this.o.db.browserProfile.findMany({ where: { status: { in: ACTIVE } }, select: { id: true } });
    for (const { id } of stale) {
      if (runningIds.has(id)) continue;
      await this.endOpenSessions(id, "lost");
      await this.setStatus(id, "stopped", "The browser was not running after a restart; it will resume from the last save.");
    }
  }

  startBackground(intervalMs = 30_000): void {
    this.reaper = setInterval(() => void this.reapIdle().catch(() => undefined), intervalMs);
    this.reaper.unref();
  }

  /** Pauses (and saves) every running profile, e.g. on shutdown. */
  async shutdown(): Promise<void> {
    if (this.reaper) clearInterval(this.reaper);
    await Promise.all([...this.live.keys()].map((id) => this.pause(id, "server_shutdown").catch(() => undefined)));
  }
}

function isBlankUrl(u: string): boolean {
  return u === "" || u === "about:blank" || u.startsWith("chrome://newtab") || u.startsWith("chrome://new-tab-page");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
