import { describe, expect, it } from "vitest";
import { DEV_MASTER_KEY, loadConfig } from "./config.ts";

const base = { DATABASE_URL: "postgresql://x", MASTER_KEY: "x".repeat(44), S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "b" };

describe("config", () => {
  it("treats empty values as unset", () => {
    const cfg = loadConfig({ ...base, USDG_ADDRESS: "", TREASURY_ADDRESS: "", CHAIN_ID: "" });
    expect(cfg.USDG_ADDRESS).toBeUndefined();
    expect(cfg.CHAIN_ID).toBeUndefined();
  });
  it("refuses the dev master key in production", () => {
    expect(() => loadConfig({ ...base, NODE_ENV: "production", MASTER_KEY: DEV_MASTER_KEY })).toThrow(/development default/);
  });
  it("refuses private-network exceptions in production", () => {
    expect(() => loadConfig({ ...base, NODE_ENV: "production", RUNTIME_ALLOW_CIDRS: "10.0.0.0/8" })).toThrow(/production/);
  });
  it("rejects a malformed token address", () => {
    expect(() => loadConfig({ ...base, USDG_ADDRESS: "0x123" })).toThrow();
  });
});
