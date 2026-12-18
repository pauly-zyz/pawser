import { z } from "zod";

const bool = z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");
const csv = z
  .string()
  .default("")
  .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean));

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().default(4000),
  /** Public base URL of the API (used in links and the MCP config snippet). */
  PUBLIC_API_URL: z.string().url().default("http://localhost:4000"),
  PUBLIC_DASHBOARD_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1),

  // Runtime
  BROWSER_IMAGE: z.string().default("pawser/browser-node:dev"),
  RUNTIME_ACCESS: z.enum(["direct", "published"]).default("direct"),
  /** Container the API runs in, joined to per-user networks (set by docker compose). */
  RUNTIME_ATTACH_CONTAINER: z.string().optional(),
  RUNTIME_DISABLE_IPV6: bool.default(true),
  /** Development only: CIDRs the browser may reach despite the private-network block. */
  RUNTIME_ALLOW_CIDRS: csv,
  BROWSER_CPUS: z.coerce.number().positive().default(1),
  BROWSER_MEMORY_MB: z.coerce.number().int().min(512).default(1536),
  BROWSER_PIDS: z.coerce.number().int().min(64).default(1024),
  MAX_PROFILES_PER_USER: z.coerce.number().int().min(1).default(10),
  MAX_ACTIVE_PER_USER: z.coerce.number().int().min(1).default(2),
  IDLE_TIMEOUT_MIN: z.coerce.number().positive().default(10),
  /** Idle timeout while a human has taken over (live-view input counts as activity). */
  TAKEOVER_IDLE_TIMEOUT_MIN: z.coerce.number().positive().default(30),
  MAX_ARCHIVE_MB: z.coerce.number().int().positive().default(512),

  // Secrets
  /** 32 random bytes, base64. Wraps every per-profile data key and signs tickets. */
  MASTER_KEY: z.string().min(40),

  // Object storage
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default("us-east-1"),
  S3_BUCKET: z.string().default("pawser-profiles"),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: bool.default(true),

  // Email (magic links). Without SMTP_URL the link is written to the API log (development only).
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default("Pawser <no-reply@pawser.local>"),

  // Credits
  FREE_CREDIT_MINUTES: z.coerce.number().int().min(0).default(60),

  // Payments: x402 on Robinhood Chain. Values come from env (see .env.example and
  // https://docs.robinhood.com/chain/connecting/); nothing chain-specific is hardcoded.
  CHAIN_ID: z.coerce.number().int().positive().optional(),
  RPC_URL: z.string().url().optional(),
  /** USDG token contract on the chain above. */
  USDG_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  /** Override the token's EIP-712 domain when the contract does not expose eip712Domain(). */
  USDG_EIP712_NAME: z.string().optional(),
  USDG_EIP712_VERSION: z.string().optional(),
  /** Treasury (payTo) address. Only the address: the treasury key never touches this server. */
  TREASURY_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  /** Hot wallet that submits transferWithAuthorization and pays gas in ETH. Keep minimal funds on it. */
  FACILITATOR_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
  /** auto: EIP-3009 "exact" if the token supports it, else the signed-transfer fallback. */
  PAYMENT_SCHEME: z.enum(["auto", "exact", "pawser-transfer"]).default("auto"),
  /** Price of one credit minute in USDG atomic units (USDG has 6 decimals: 1000 = $0.001). */
  PRICE_PER_MINUTE_ATOMIC: z.coerce.bigint().positive().default(1000n),
  /** Minutes sold by default in one x402 payment. */
  TOPUP_MINUTES: z.coerce.number().int().positive().default(60),
  MIN_CONFIRMATIONS: z.coerce.number().int().min(1).default(1),
  QUOTE_TTL_SECONDS: z.coerce.number().int().min(60).default(600),

  // Rate limits
  RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(120),
  /** Comma-separated origins allowed to call the API from a browser (dashboard). */
  CORS_ORIGINS: csv,
});

export type Config = z.infer<typeof schema>;

/** Well-known development key used by docker-compose.yml when MASTER_KEY is unset. */
export const DEV_MASTER_KEY = "ZGV2LW9ubHktcGF3c2VyLW1hc3Rlci1rZXktMzJieXQ=";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat empty values (KEY= in .env) as unset so optional settings stay optional.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ""));
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  const cfg = parsed.data;
  if (cfg.NODE_ENV === "production" && cfg.MASTER_KEY === DEV_MASTER_KEY) {
    throw new Error("MASTER_KEY is the public development default; generate your own with: openssl rand -base64 32");
  }
  if (cfg.NODE_ENV === "production" && cfg.RUNTIME_ALLOW_CIDRS.length > 0) {
    throw new Error("RUNTIME_ALLOW_CIDRS punches holes in the private-network block and is refused in production");
  }
  return cfg;
}
