import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptArchive, encryptArchive, generateWrappedKey, parseMasterKey, unwrapKey } from "./crypto.ts";

const master = randomBytes(32);

describe("profile envelope encryption", () => {
  it("round-trips an archive", () => {
    const wrapped = generateWrappedKey(master, "p1");
    const dek = unwrapKey(master, wrapped, "p1");
    const data = randomBytes(10_000);
    const blob = encryptArchive(dek, data, "p1");
    expect(blob.includes(data.subarray(0, 64))).toBe(false);
    expect(decryptArchive(dek, blob, "p1").equals(data)).toBe(true);
  });

  it("uses a different data key per profile", () => {
    const a = unwrapKey(master, generateWrappedKey(master, "a"), "a");
    const b = unwrapKey(master, generateWrappedKey(master, "b"), "b");
    expect(a.equals(b)).toBe(false);
  });

  it("refuses a wrapped key under the wrong master key", () => {
    const wrapped = generateWrappedKey(master, "p1");
    expect(() => unwrapKey(randomBytes(32), wrapped, "p1")).toThrow();
  });

  it("refuses an archive moved to another profile", () => {
    const dek = unwrapKey(master, generateWrappedKey(master, "p1"), "p1");
    const blob = encryptArchive(dek, Buffer.from("cookies"), "p1");
    expect(() => decryptArchive(dek, blob, "p2")).toThrow();
  });

  it("detects tampering", () => {
    const dek = unwrapKey(master, generateWrappedKey(master, "p1"), "p1");
    const blob = encryptArchive(dek, Buffer.from("cookies"), "p1");
    blob[blob.length - 20]! ^= 1;
    expect(() => decryptArchive(dek, blob, "p1")).toThrow();
  });

  it("validates the master key length", () => {
    expect(() => parseMasterKey(randomBytes(16).toString("base64"))).toThrow();
    expect(parseMasterKey(randomBytes(32).toString("base64")).length).toBe(32);
  });
});
