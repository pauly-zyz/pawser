export type ProfileStatus = "stopped" | "starting" | "idle" | "working" | "human_takeover" | "pausing" | "error";

export interface HumanRequest {
  id: string;
  reason: string;
  status?: "open" | "resolved" | "cancelled";
  createdAt: string;
  resolvedAt?: string | null;
}

export interface Profile {
  id: string;
  name: string;
  status: ProfileStatus;
  statusMessage: string | null;
  lastActionAt: string | null;
  lastStartedAt: string | null;
  lastPausedAt: string | null;
  takeoverAt: string | null;
  archiveBytes: number | null;
  lastTabs: string[] | null;
  createdAt: string;
  humanRequests?: HumanRequest[];
}

export interface Me {
  user: { id: string; email: string; createdAt: string };
  creditMinutes: number;
  limits: { maxProfiles: number; maxActive: number; idleTimeoutMin: number };
  mcpUrl: string;
}

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  profileId: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  profile: { name: string } | null;
}

export interface ActionLogEntry {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  result: string | null;
  durationMs: number;
  createdAt: string;
}

export interface Billing {
  creditMinutes: number;
  ledger: { id: string; kind: string; deltaMinutes: number; memo: string | null; createdAt: string }[];
  payments: { id: string; scheme: string; chainId: number; txHash: string; payer: string; amountAtomic: string; minutes: number; status: string; createdAt: string }[];
  sessions: { id: string; profileId: string; startedAt: string; endedAt: string | null; billedMinutes: number; endReason: string | null }[];
  pricing: { enabled: boolean; network: string | null; asset: string | null; payTo: string | null; pricePerMinuteAtomic: string; decimals: number; topupMinutes: number };
}
