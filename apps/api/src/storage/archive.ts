import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip, createGunzip } from "node:zlib";
import tar from "tar-stream";

/**
 * Paths inside the Chromium user-data-dir that are pure cache or runtime state.
 * Dropping them keeps archives small; login state (Cookies, Local Storage,
 * IndexedDB, Session Storage, Sessions/) is kept.
 */
const EXCLUDE = [
  /(^|\/)Cache\//,
  /(^|\/)Code Cache\//,
  /(^|\/)GPUCache\//,
  /(^|\/)DawnGraphiteCache\//,
  /(^|\/)DawnWebGPUCache\//,
  /(^|\/)GrShaderCache\//,
  /(^|\/)GraphiteDawnCache\//,
  /(^|\/)ShaderCache\//,
  /(^|\/)Service Worker\/CacheStorage\//,
  /(^|\/)Service Worker\/ScriptCache\//,
  /(^|\/)component_crx_cache\//,
  /(^|\/)extensions_crx_cache\//,
  /(^|\/)Crashpad\//,
  /(^|\/)BrowserMetrics/,
  /(^|\/)Singleton(Lock|Socket|Cookie)$/,
  /(^|\/)optimization_guide_/,
];

export function isExcluded(name: string): boolean {
  return EXCLUDE.some((re) => re.test(name));
}

/**
 * Re-packs a tar stream without cache entries and gzips it into a buffer.
 * `maxBytes` caps both the uncompressed profile size and the compressed result.
 */
export async function packProfile(source: Readable, maxBytes: number): Promise<Buffer> {
  const extract = tar.extract();
  const pack = tar.pack();
  let uncompressed = 0;
  extract.on("entry", (header, stream, next) => {
    if (isExcluded(header.name) || (header.type !== "file" && header.type !== "directory")) {
      stream.on("end", next);
      stream.resume();
      return;
    }
    uncompressed += header.size ?? 0;
    if (uncompressed > maxBytes) {
      extract.destroy(new Error(`profile archive exceeds ${maxBytes} bytes`));
      return;
    }
    stream.pipe(pack.entry(header, next));
  });
  extract.on("finish", () => pack.finalize());

  const chunks: Buffer[] = [];
  let size = 0;
  const collect = async function* (src: AsyncIterable<Buffer>) {
    for await (const c of src) {
      size += c.length;
      if (size > maxBytes) throw new Error(`profile archive exceeds ${maxBytes} bytes`);
      chunks.push(c);
    }
  };
  const packing = pipeline(pack, createGzip({ level: 6 }), collect);
  try {
    await pipeline(source, extract);
  } catch (e) {
    pack.destroy(e as Error);
    await packing.catch(() => undefined);
    throw e;
  }
  await packing;
  return Buffer.concat(chunks);
}

/** Gunzips a packed profile into a tar stream for the runtime to restore. */
export function unpackProfile(gz: Buffer): Readable {
  return Readable.from(gz).pipe(createGunzip());
}
