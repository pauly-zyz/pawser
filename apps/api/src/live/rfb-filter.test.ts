import { describe, expect, it } from "vitest";
import { RfbClientFilter } from "./rfb-filter.ts";

const handshake = Buffer.concat([Buffer.from("RFB 003.008\n"), Buffer.from([1]), Buffer.from([1])]);
const fbRequest = Buffer.from([3, 1, 0, 0, 0, 0, 5, 0, 3, 32]);
const key = Buffer.from([4, 1, 0, 0, 0, 0, 0, 0x61]);
const pointer = Buffer.from([5, 1, 0, 10, 0, 20]);
const cut = Buffer.concat([Buffer.from([6, 0, 0, 0, 0, 0, 0, 3]), Buffer.from("abc")]);
const encodings = Buffer.from([2, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 1]);

describe("RfbClientFilter", () => {
  it("passes the handshake and non-input messages in view-only mode", () => {
    const f = new RfbClientFilter(() => false);
    const out = f.push(Buffer.concat([handshake, encodings, fbRequest]));
    expect(out.equals(Buffer.concat([handshake, encodings, fbRequest]))).toBe(true);
  });

  it("drops keyboard, mouse and clipboard input while not in takeover", () => {
    const f = new RfbClientFilter(() => false);
    f.push(handshake);
    expect(f.push(Buffer.concat([key, pointer, cut, fbRequest])).equals(fbRequest)).toBe(true);
  });

  it("forwards input during takeover and reports activity", () => {
    let n = 0;
    const f = new RfbClientFilter(() => true, () => n++);
    f.push(handshake);
    expect(f.push(Buffer.concat([key, pointer])).equals(Buffer.concat([key, pointer]))).toBe(true);
    expect(n).toBe(2);
  });

  it("handles messages split across frames", () => {
    const f = new RfbClientFilter(() => true);
    const all = Buffer.concat([handshake, key, cut]);
    const out = [...all].map((b) => f.push(Buffer.from([b])));
    expect(Buffer.concat(out).equals(all)).toBe(true);
  });

  it("parses the extended-clipboard pseudo message (negative length)", () => {
    const f = new RfbClientFilter(() => false);
    f.push(handshake);
    const ext = Buffer.from("06000000fffffff81f00000100000000", "hex");
    expect(f.push(Buffer.concat([ext, fbRequest])).equals(fbRequest)).toBe(true);
  });

  it("filters QEMU extended key events and passes fences", () => {
    const f = new RfbClientFilter(() => false);
    f.push(handshake);
    const qemuKey = Buffer.from([255, 0, 0, 1, 0, 0, 0, 0x61, 0, 0, 0, 30]);
    const fence = Buffer.from([248, 0, 0, 0, 0, 0, 0, 3, 2, 0xaa, 0xbb]);
    expect(f.push(Buffer.concat([qemuKey, fence])).equals(fence)).toBe(true);
  });

  it("closes on unknown message types", () => {
    const f = new RfbClientFilter(() => true);
    f.push(handshake);
    expect(() => f.push(Buffer.from([99, 0, 0]))).toThrow();
  });
});
