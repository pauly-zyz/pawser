import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Envelope encryption for browser profiles.
 *  - every profile has its own random 256-bit data key (DEK)
 *  - the DEK is stored only wrapped (AES-256-GCM) with the master key from env
 *  - profile archives are encrypted with the DEK (AES-256-GCM), with the profile
 *    id as additional authenticated data so an archive cannot be swapped between profiles
 */

const MAGIC = Buffer.from("PWSR1");
const IV_LEN = 12;
const TAG_LEN = 16;

export function parseMasterKey(value: string): Buffer {
  const key = Buffer.from(value, "base64");
  if (key.length !== 32) throw new Error("MASTER_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)");
  return key;
}

function seal(key: Buffer, plaintext: Buffer, aad: string): Buffer {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([MAGIC, iv, ct, cipher.getAuthTag()]);
}

function open(key: Buffer, blob: Buffer, aad: string): Buffer {
  if (blob.length < MAGIC.length + IV_LEN + TAG_LEN || !blob.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("not a Pawser encrypted blob");
  }
  const iv = blob.subarray(MAGIC.length, MAGIC.length + IV_LEN);
  const tag = blob.subarray(blob.length - TAG_LEN);
  const ct = blob.subarray(MAGIC.length + IV_LEN, blob.length - TAG_LEN);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  // final() throws if the tag does not verify: nothing is returned unauthenticated.
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

export function generateWrappedKey(masterKey: Buffer, profileId: string): string {
  return seal(masterKey, randomBytes(32), `dek:${profileId}`).toString("base64");
}

export function unwrapKey(masterKey: Buffer, wrapped: string, profileId: string): Buffer {
  return open(masterKey, Buffer.from(wrapped, "base64"), `dek:${profileId}`);
}

export function encryptArchive(dek: Buffer, archive: Buffer, profileId: string): Buffer {
  return seal(dek, archive, `archive:${profileId}`);
}

export function decryptArchive(dek: Buffer, blob: Buffer, profileId: string): Buffer {
  return open(dek, blob, `archive:${profileId}`);
}
