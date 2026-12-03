import crypto from "crypto";

const ALGO = "aes-256-gcm";
const IV_LEN = 12;
const AUTH_TAG_LEN = 16;
const SALT_LEN = 16;
const KEY_LEN = 32;
const V2_PREFIX = "v2:";

const DEV_FALLBACK = "dev-only-change-in-production-32b!!";

function isLocalDevOrTest(): boolean {
  const env = process.env.NODE_ENV;
  return env === "development" || env === "test";
}

function getSecretMaterial(): string {
  const secret = process.env.API_KEY_ENCRYPTION_SECRET;
  if (!isLocalDevOrTest()) {
    if (!secret || secret.length < 16) {
      throw new Error(
        "API_KEY_ENCRYPTION_SECRET must be set to a strong value (16+ chars) in production",
      );
    }
    return secret;
  }
  return secret && secret.length >= 8 ? secret : DEV_FALLBACK;
}

function deriveV1Key(): Buffer {
  return crypto.createHash("sha256").update(getSecretMaterial()).digest();
}

function deriveV2Key(salt: Buffer): Buffer {
  return crypto.scryptSync(getSecretMaterial(), salt, KEY_LEN, {
    N: 16384,
    r: 8,
    p: 1,
  });
}

/**
 * Encrypt plaintext using AES-256-GCM with per-payload random salt + scrypt KDF.
 * Format: `v2:<saltB64>:<ivB64>:<tagB64>:<ciphertextB64>`.
 */
export function encryptApiKey(plaintext: string): string {
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = deriveV2Key(salt);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${V2_PREFIX}${salt.toString("base64")}:${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
}

/**
 * Decrypt payloads encrypted with either v2 (scrypt + AES-256-GCM)
 * or legacy v1 (`base64(iv + ciphertext + tag)` with SHA-256 KDF).
 */
export function decryptApiKey(payload: string): string {
  if (!payload || typeof payload !== "string") {
    throw new Error("Invalid encrypted payload");
  }

  if (payload.startsWith(V2_PREFIX)) {
    const parts = payload.slice(V2_PREFIX.length).split(":");
    if (parts.length !== 4) {
      throw new Error("Malformed v2 encrypted payload");
    }
    const [saltB64, ivB64, tagB64, dataB64] = parts;
    const salt = Buffer.from(saltB64, "base64");
    const iv = Buffer.from(ivB64, "base64");
    const tag = Buffer.from(tagB64, "base64");
    const data = Buffer.from(dataB64, "base64");
    if (salt.length !== SALT_LEN || iv.length !== IV_LEN || tag.length !== AUTH_TAG_LEN) {
      throw new Error("Invalid v2 encrypted payload lengths");
    }
    const key = deriveV2Key(salt);
    const decipher = crypto.createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  }

  // Legacy v1 payload compatibility
  const buf = Buffer.from(payload, "base64");
  if (buf.length < IV_LEN + AUTH_TAG_LEN) {
    throw new Error("Encrypted payload is truncated or corrupt");
  }
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(buf.length - AUTH_TAG_LEN);
  const data = buf.subarray(IV_LEN, buf.length - AUTH_TAG_LEN);
  const decipher = crypto.createDecipheriv(ALGO, deriveV1Key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export function isEncryptionConfiguredForProduction(): boolean {
  const secret = process.env.API_KEY_ENCRYPTION_SECRET;
  return Boolean(secret && secret.length >= 16);
}
