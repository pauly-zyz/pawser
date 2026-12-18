import { execSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Applies pending migrations to the dedicated test database when DB-backed
 * tests are enabled. Suites truncate tables themselves between tests.
 */
export default function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return;
  const cwd = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  execSync("pnpm exec prisma migrate deploy", { cwd, env: { ...process.env, DATABASE_URL: url }, stdio: "inherit" });
}
