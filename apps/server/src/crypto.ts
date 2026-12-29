import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

const DEV_FALLBACK = "viocode-dev-secret-do-not-use-in-production";
const SALT = "viocode-aes-256-gcm";
let warnedFallback = false;

export interface SecretBox {
  key: Buffer;
  usingDevFallback: boolean;
  warning: string | null;
}

export function loadSecretBox(env: NodeJS.ProcessEnv = process.env, options: { hosted?: boolean } = {}): SecretBox {
  const configured = env.VIOCODE_SECRET_KEY?.trim();
  if (options.hosted && !configured) {
    throw new Error("VIOCODE_HOSTED requires VIOCODE_SECRET_KEY. Generate one with: openssl rand -hex 32");
  }
  const usingDevFallback = !configured;
  if (usingDevFallback && !warnedFallback) {
    warnedFallback = true;
    console.warn(
      "VIOCODE_SECRET_KEY is not set. Viocode is using a development fallback key. Set VIOCODE_SECRET_KEY before storing real API keys.",
    );
  }
  const material = configured || DEV_FALLBACK;
  return {
    key: scryptSync(material, SALT, 32),
    usingDevFallback,
    warning: usingDevFallback
      ? "VIOCODE_SECRET_KEY is not set. Secrets are encrypted with a development fallback key."
      : null,
  };
}

export function encryptSecret(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64");
}

export function decryptSecret(payload: string, key: Buffer): string {
  const buffer = Buffer.from(payload, "base64");
  const iv = buffer.subarray(0, 12);
  const tag = buffer.subarray(12, 28);
  const encrypted = buffer.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 4) return "****";
  return `${"*".repeat(Math.min(12, trimmed.length - 4))}${trimmed.slice(-4)}`;
}
