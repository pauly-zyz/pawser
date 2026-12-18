export const PROFILE_STATUSES = ["stopped", "starting", "idle", "working", "human_takeover", "pausing", "error"] as const;
export type ProfileStatus = (typeof PROFILE_STATUSES)[number];

/** Statuses in which a container is (or is about to be) running and billable. */
export const ACTIVE_STATUSES: readonly ProfileStatus[] = ["starting", "idle", "working", "human_takeover", "pausing"];

export interface ResourceLimits {
  /** CPU cores, may be fractional (e.g. 1.5). */
  cpus: number;
  memoryMb: number;
  pids: number;
}
