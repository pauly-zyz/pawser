import { Readable } from "node:stream";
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
export function packProfile(source: Readable, maxBytes: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const extract = tar.extract();
    const pack = tar.pack();
    const gzip = createGzip({ level: 6 });
    const chunks: Buffer[] = [];
    let uncompressed = 0;
    let compressed = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      for (const st of [source, extract, pack, gzip] as { destroy: (e?: Error) => void; on: (ev: string, fn: () => void) => void }[]) {
        st.on("error", () => undefined); // swallow follow-up errors from teardown
        st.destroy();
      }
      reject(err);
    };

    extract.on("entry", (header, stream, next) => {
      const skip = isExcluded(header.name) || (header.type !== "file" && header.type !== "directory");
      if (!skip) uncompressed += header.size ?? 0;
      if (skip || uncompressed > maxBytes) {
        stream.on("end", () => next());
        stream.resume();
        if (!skip) fail(new Error(`profile archive exceeds ${maxBytes} bytes`));
        return;
      }
      stream.pipe(pack.entry(header, next));
    });
    extract.on("finish", () => pack.finalize());
    gzip.on("data", (c: Buffer) => {
      compressed += c.length;
      if (compressed > maxBytes) return fail(new Error(`profile archive exceeds ${maxBytes} bytes`));
      chunks.push(c);
    });
    gzip.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    for (const st of [source, extract, pack, gzip] as { on: (ev: string, fn: (e: Error) => void) => void }[]) {
      st.on("error", fail);
    }
    pack.pipe(gzip);
    source.pipe(extract);
  });
}

/** Gunzips a packed profile into a tar stream for the runtime to restore. */
export function unpackProfile(gz: Buffer): Readable {
  return Readable.from(gz).pipe(createGunzip());
}
