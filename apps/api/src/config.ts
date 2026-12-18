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
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  const cfg = parsed.data;
  if (cfg.NODE_ENV === "production" && cfg.RUNTIME_ALLOW_CIDRS.length > 0) {
    throw new Error("RUNTIME_ALLOW_CIDRS punches holes in the private-network block and is refused in production");
  }
  return cfg;
}
