import { isIP } from "node:net";

export const PLACEHOLDER_SECRETS = new Set([
  "change-me-before-storing-real-keys",
  "viocode-dev-secret-do-not-use-in-production",
  "changeme",
  "secret",
  "password",
]);

export interface HostedRuntime {
  hosted: boolean;
  publicUrl: string | null;
  allowSignup: boolean;
  trustProxy: boolean;
}

export function envFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export function envFlagDefault(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") return false;
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") return true;
  return fallback;
}

export function loadHostedRuntime(env: NodeJS.ProcessEnv = process.env, override?: Partial<HostedRuntime>): HostedRuntime {
  const hosted = override?.hosted ?? envFlag(env.VIOCODE_HOSTED);
  const publicUrl = normalizePublicUrl(override?.publicUrl ?? env.VIOCODE_PUBLIC_URL ?? null);
  return {
    hosted,
    publicUrl,
    allowSignup: override?.allowSignup ?? envFlagDefault(env.VIOCODE_ALLOW_SIGNUP, true),
    trustProxy: override?.trustProxy ?? (hosted || envFlag(env.VIOCODE_TRUST_PROXY)),
  };
}

export function normalizePublicUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    parsed.hash = "";
    parsed.search = "";
    parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

export function assertHostedSecrets(options: {
  hosted: boolean;
  secretKey?: string | null;
  publicUrl?: string | null;
}): void {
  if (!options.hosted) return;
  const secret = options.secretKey?.trim() ?? "";
  if (!secret) {
    throw new Error("VIOCODE_HOSTED requires VIOCODE_SECRET_KEY. Generate one with: openssl rand -hex 32");
  }
  if (secret.length < 32 || PLACEHOLDER_SECRETS.has(secret)) {
    throw new Error("VIOCODE_SECRET_KEY is missing, too short, or still a placeholder. Generate one with: openssl rand -hex 32");
  }
  if (!options.publicUrl) {
    throw new Error("VIOCODE_HOSTED requires VIOCODE_PUBLIC_URL, for example https://app.viocode.dev");
  }
  const parsed = new URL(options.publicUrl);
  if (parsed.protocol !== "https:" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error("VIOCODE_PUBLIC_URL must use https in hosted mode.");
  }
}

export function publicOrigin(publicUrl: string | null): string | null {
  if (!publicUrl) return null;
  try {
    return new URL(publicUrl).origin;
  } catch {
    return null;
  }
}

export function requestIsHttps(options: {
  publicUrl: string | null;
  forwardedProto?: string | null;
  trustProxy: boolean;
}): boolean {
  if (options.publicUrl?.startsWith("https://")) return true;
  if (options.trustProxy && options.forwardedProto?.split(",")[0]?.trim() === "https") return true;
  return false;
}

export function clientIp(options: {
  forwardedFor?: string | null;
  realIp?: string | null;
  remoteAddress?: string | null;
  trustProxy: boolean;
}): string {
  if (options.trustProxy) {
    const forwarded = options.forwardedFor?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
    if (options.realIp?.trim()) return options.realIp.trim();
  }
  return options.remoteAddress?.trim() || "unknown";
}

export function originAllowed(options: {
  origin: string | undefined;
  hosted: boolean;
  publicUrl: string | null;
  hostHeader?: string | null;
}): boolean {
  if (!options.origin) return !options.hosted;
  let originUrl: URL;
  try {
    originUrl = new URL(options.origin);
  } catch {
    return false;
  }
  if (options.hosted) {
    const allowed = publicOrigin(options.publicUrl);
    return Boolean(allowed && originUrl.origin === allowed);
  }
  if (options.hostHeader && originUrl.host === options.hostHeader) return true;
  return originUrl.hostname === "localhost" || originUrl.hostname === "127.0.0.1" || originUrl.hostname === "[::1]";
}

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0";
}

export function ipIsPrivate(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const parts = ip.split(".").map((part) => Number(part));
    const [a, b] = parts;
    if (a === undefined || b === undefined) return true;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const normalized = ip.toLowerCase();
    if (normalized === "::1" || normalized === "::") return true;
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
    if (normalized.startsWith("fe80")) return true;
    if (normalized.startsWith("::ffff:")) return ipIsPrivate(normalized.slice(7));
    return false;
  }
  return true;
}
