import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Symmetric encryption for vault secrets (passwords, private notes). AES-256-GCM with a 32-byte key read from
 * the VAULT_KEY environment secret (base64 or hex). The stored blob is `v1.<iv>.<tag>.<ciphertext>` (base64
 * parts) — the IV is random per write, and the GCM tag makes tampering detectable. The key never leaves the
 * server and is never written to the database; a secret is only decrypted on an explicit, audited reveal.
 */

export class VaultKeyError extends Error {}

function getKey(): Buffer {
  const raw = process.env.VAULT_KEY?.trim();
  if (!raw) throw new VaultKeyError("The credential vault isn't set up yet: ask a director to add a VAULT_KEY secret to the deployment.");
  let key: Buffer;
  try {
    key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  } catch {
    throw new VaultKeyError("VAULT_KEY is not valid base64 or hex.");
  }
  if (key.length !== 32) throw new VaultKeyError("VAULT_KEY must decode to exactly 32 bytes (a 256-bit key).");
  return key;
}

/** True when a VAULT_KEY is configured and valid — lets the UI show a setup notice instead of failing. */
export function vaultReady(): boolean {
  try { getKey(); return true; } catch { return false; }
}

export function encryptSecret(plain: string): string {
  const key = getKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64")}.${tag.toString("base64")}.${enc.toString("base64")}`;
}

export function decryptSecret(blob: string): string {
  const key = getKey();
  const parts = blob.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new VaultKeyError("This secret is stored in an unrecognised format.");
  const [, ivB64, tagB64, dataB64] = parts;
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]);
  return dec.toString("utf8");
}
