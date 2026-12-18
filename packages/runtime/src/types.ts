import type { Readable } from "node:stream";
import type { ResourceLimits } from "@pawser/shared";

export interface RuntimeEndpoints {
  /** WebSocket URL Playwright connects to with connectOverCDP (send `x-pawser-token`). */
  cdpWsUrl: string;
  /** WebSocket URL carrying raw RFB (VNC) bytes, for noVNC via the API proxy. */
  vncWsUrl: string;
  /** Base HTTP URL of the in-container runner (healthz, shutdown). */
  httpUrl: string;
  /** Per-instance secret required by every runner endpoint except /healthz. */
  token: string;
}

export interface RuntimeInstance {
  profileId: string;
  userId: string;
  /** Implementation-specific id (Docker container id, VM id, ...). */
  instanceId: string;
  endpoints: RuntimeEndpoints;
  startedAt: Date;
}

export interface StartOptions {
  profileId: string;
  userId: string;
  limits: ResourceLimits;
  /**
   * Optional tar stream to unpack into the profile directory before the browser
   * starts (the decrypted profile archive). Entries are relative to the
   * profile root, i.e. `data/Default/Cookies`.
   */
  restore?: Readable;
}

export interface StopOptions {
  /**
   * Called with a tar stream of the profile directory after the browser has
   * been closed gracefully and before the instance is destroyed. The instance
   * is only destroyed once the returned promise settles. Omit to discard.
   */
  save?: (archive: Readable) => Promise<void>;
}

/**
 * Isolation backend for browser instances. One instance per profile.
 * DockerRuntime is the first implementation; a Firecracker/microVM runtime
 * only has to implement this interface.
 */
export interface Runtime {
  start(opts: StartOptions): Promise<RuntimeInstance>;
  stop(profileId: string, opts?: StopOptions): Promise<void>;
  get(profileId: string): Promise<RuntimeInstance | null>;
  list(filter?: { userId?: string }): Promise<RuntimeInstance[]>;
}

export class RuntimeError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "RuntimeError";
  }
}
