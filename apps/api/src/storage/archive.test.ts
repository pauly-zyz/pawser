import { Readable } from "node:stream";
import tar from "tar-stream";
import { describe, expect, it } from "vitest";
import { isExcluded, packProfile, unpackProfile } from "./archive.ts";

async function makeTar(files: Record<string, string>): Promise<Readable> {
  const pack = tar.pack();
  for (const [name, body] of Object.entries(files)) pack.entry({ name }, body);
  pack.finalize();
  return pack as unknown as Readable;
}

async function listTar(stream: Readable): Promise<string[]> {
  const extract = tar.extract();
  const names: string[] = [];
  extract.on("entry", (h, s, next) => {
    names.push(h.name);
    s.on("end", next);
    s.resume();
  });
  await new Promise<void>((resolve, reject) => {
    extract.on("finish", resolve);
    extract.on("error", reject);
    stream.pipe(extract);
  });
  return names;
}

describe("profile archive", () => {
  it("keeps login state and drops caches", async () => {
    const src = await makeTar({
      "data/Default/Cookies": "c",
      "data/Default/Local Storage/leveldb/000003.log": "ls",
      "data/Default/Sessions/Session_1": "s",
      "data/Default/Cache/Cache_Data/data_0": "x",
      "data/Default/Code Cache/js/index": "x",
      "data/GPUCache/data_1": "x",
      "data/SingletonLock": "x",
    });
    const gz = await packProfile(src, 10_000_000);
    const names = await listTar(unpackProfile(gz));
    expect(names.sort()).toEqual([
      "data/Default/Cookies",
      "data/Default/Local Storage/leveldb/000003.log",
      "data/Default/Sessions/Session_1",
    ]);
  });

  it("enforces a size cap", async () => {
    const src = await makeTar({ "data/big": "x".repeat(200_000) });
    await expect(packProfile(src, 1_000)).rejects.toThrow(/exceeds/);
  });

  it("classifies paths", () => {
    expect(isExcluded("data/Default/Service Worker/CacheStorage/abc")).toBe(true);
    expect(isExcluded("data/Default/IndexedDB/https_x/000.log")).toBe(false);
  });
});
