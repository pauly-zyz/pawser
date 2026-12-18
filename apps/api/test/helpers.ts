import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { createDb, type Db } from "../src/db.ts";

export const dbUrl = process.env.TEST_DATABASE_URL;
export const dockerEnabled = process.env.PAWSER_DOCKER_TESTS === "1";

export function testDb(): Db {
  if (!dbUrl) throw new Error("TEST_DATABASE_URL not set");
  return createDb(dbUrl);
}

/** Empties every table of the test database (schema is kept). */
export async function resetDb(db: Db): Promise<void> {
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length === 0) return;
  await db.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} CASCADE`);
}

export const masterKey = () => randomBytes(32);

/** A tiny website with a cookie-based login, served on all interfaces. */
export function startSite(): Promise<Server> {
  const server = createServer((req, res) => {
    const cookie = req.headers.cookie ?? "";
    if (req.url === "/login") {
      res.writeHead(302, { "set-cookie": "session=beagle; Max-Age=86400; Path=/; HttpOnly", location: "/" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    const who = /session=(\w+)/.exec(cookie)?.[1];
    res.end(`<title>Test site ${req.url}</title>
      <h1>${who ? `logged in as ${who}` : "anonymous"}</h1>
      <form onsubmit="event.preventDefault(); document.querySelector('#out').textContent = 'hello ' + document.querySelector('#name').value">
        <label for="name">Your name</label><input id="name" name="name">
        <label for="pw">Password</label><input id="pw" type="password" name="password">
        <button type="submit">Greet</button>
      </form>
      <p id="out"></p>
      <a href="/second">Second page</a>`);
  });
  return new Promise((r) => server.listen(0, "0.0.0.0", () => r(server)));
}
