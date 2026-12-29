import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { AuthMode, UserAccount } from "@viocode/core";
import type { Store } from "./store.js";

export const SESSION_COOKIE = "viocode_session";
export const LOCAL_USER_ID = "local";
const SESSION_DAYS = 30;
const KEYLEN = 64;

export interface AuthUser {
  id: string;
  email: string;
  handle: string;
  displayName: string;
  role: UserAccount["role"];
}

export function resolveAuthMode(env: NodeJS.ProcessEnv = process.env, override?: AuthMode): AuthMode {
  if (override) return override;
  return env.VIOCODE_AUTH_MODE === "required" ? "required" : "local";
}

export function hashPassword(password: string, salt = randomBytes(16).toString("hex")): { hash: string; salt: string } {
  const hash = scryptSync(password, salt, KEYLEN).toString("hex");
  return { hash, salt };
}

export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const actual = scryptSync(password, salt, KEYLEN);
  const expected = Buffer.from(expectedHash, "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newSessionToken(): string {
  return randomBytes(32).toString("hex");
}

export function sessionExpiry(now = new Date()): Date {
  return new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) cookies[key] = decodeURIComponent(value);
  }
  return cookies;
}

export function sessionCookie(token: string, maxAgeSeconds = SESSION_DAYS * 24 * 60 * 60, secure = false): string {
  const secureFlag = secure ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=${maxAgeSeconds}`;
}

export function clearSessionCookie(secure = false): string {
  const secureFlag = secure ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=0`;
}

export function readBearer(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
}

export async function ensureLocalUser(store: Store): Promise<UserAccount> {
  const existing = await store.getUser(LOCAL_USER_ID);
  if (existing) return existing;
  const password = hashPassword(randomBytes(24).toString("hex"));
  try {
    return await store.createUser({
      id: LOCAL_USER_ID,
      email: "local@viocode.local",
      handle: "local",
      displayName: "You",
      passwordHash: password.hash,
      passwordSalt: password.salt,
      role: "owner",
    });
  } catch {
    const created = await store.getUser(LOCAL_USER_ID);
    if (created) return created;
    throw new Error("Could not create the local owner account.");
  }
}

export async function resolveRequestUser(options: {
  store: Store;
  authMode: AuthMode;
  cookieHeader?: string;
  authorization?: string;
}): Promise<AuthUser | null> {
  const cookies = parseCookies(options.cookieHeader);
  const token = readBearer(options.authorization) ?? cookies[SESSION_COOKIE] ?? null;
  if (token) {
    const session = await options.store.getSessionByTokenHash(hashToken(token));
    if (session && session.expiresAt.getTime() > Date.now()) {
      const user = await options.store.getUser(session.userId);
      if (user) return toAuthUser(user);
    }
  }
  if (options.authMode === "local") {
    const local = await ensureLocalUser(options.store);
    return toAuthUser(local);
  }
  return null;
}

export const RUNNER_TOKEN_REJECTED = "Runner token rejected";

export async function resolveRunnerAuth(options: {
  store: Store;
  authMode: AuthMode;
  authorization?: string;
  queryToken?: string | null;
}): Promise<{ user: AuthUser; organizationId: string } | null> {
  const token = readBearer(options.authorization) ?? options.queryToken?.trim() ?? null;
  if (token) {
    const session = await options.store.getSessionByTokenHash(hashToken(token));
    if (!session || session.kind !== "bearer" || session.expiresAt.getTime() <= Date.now()) return null;
    const account = await options.store.getUser(session.userId);
    if (!account) return null;
    const organizationId = await resolveRunnerOrganization(options.store, account, session.organizationId);
    if (!organizationId) return null;
    return { user: toAuthUser(account), organizationId };
  }
  if (options.authMode === "local") {
    const local = await ensureLocalUser(options.store);
    const organizationId = await resolveRunnerOrganization(options.store, local, local.activeOrganizationId);
    if (!organizationId) return null;
    return { user: toAuthUser(local), organizationId };
  }
  return null;
}

async function resolveRunnerOrganization(
  store: Store,
  account: UserAccount,
  preferredOrganizationId?: string | null,
): Promise<string | null> {
  const requested = preferredOrganizationId?.trim() || account.activeOrganizationId;
  if (requested) {
    const membership = await store.getOrganizationMember(requested, account.id);
    if (membership) return requested;
  }
  const personal = await store.ensurePersonalOrganization(account);
  return personal.id;
}

export function toAuthUser(user: UserAccount): AuthUser {
  return {
    id: user.id,
    email: user.email,
    handle: user.handle,
    displayName: user.displayName,
    role: user.role,
  };
}

export function publicPath(path: string): boolean {
  return path === "/api/health" || path.startsWith("/api/auth/");
}
