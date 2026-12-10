import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { env } from "../env.js";

// AES-256-GCM with random IV per value. Ciphertext format:
// "v1:<iv-hex>:<authTag-hex>:<ciphertext-hex>"
// The "v1" prefix enables key rotation: when a new key is deployed, old
// ciphertexts still identify which version encrypted them.

const KEY_VERSION = "v1";
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

const getEncryptionKey = (): Buffer => Buffer.from(env.DATA_ENCRYPTION_KEY, "base64");
const getIndexKey = (): Buffer => Buffer.from(env.DATA_INDEX_KEY, "base64");

export const encrypt = (plaintext: string): string => {
  const key = getEncryptionKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${KEY_VERSION}:${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
};

export const decrypt = (ciphertext: string): string => {
  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== KEY_VERSION) {
    throw new Error("Unsupported ciphertext format or key version");
  }
  const [, ivHex, authTagHex, encryptedHex] = parts;
  const key = getEncryptionKey();
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivHex!, "hex"), { authTagLength: AUTH_TAG_BYTES });
  decipher.setAuthTag(Buffer.from(authTagHex!, "hex"));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(encryptedHex!, "hex")), decipher.final()]);
  return decrypted.toString("utf8");
};

// HMAC-SHA256 blind index for uniqueness lookups without storing plaintext.
export const blindIndex = (value: string): string => {
  return createHmac("sha256", getIndexKey()).update(value).digest("hex");
};

// Extract last N characters for display masking (stored in plain alongside ciphertext).
export const last4 = (value: string): string => value.slice(-4);
