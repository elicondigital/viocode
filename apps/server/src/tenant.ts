import { AsyncLocalStorage } from "node:async_hooks";
import type { Organization, OrganizationRole } from "@viocode/core";
import type { AuthUser } from "./auth.js";
import { StoreError, type Store } from "./store.js";

export const ORG_HEADER = "x-viocode-org";

export interface TenantContext {
  organization: Organization;
  role: OrganizationRole;
}

export const tenantStorage = new AsyncLocalStorage<TenantContext>();

export function currentOrganizationId(): string | undefined {
  return tenantStorage.getStore()?.organization.id;
}

export async function resolveTenant(options: {
  store: Store;
  user: AuthUser;
  headerOrgId?: string | null;
}): Promise<TenantContext> {
  const account = await options.store.getUser(options.user.id);
  if (!account) throw new StoreError(401, "unauthorized", "Sign in required.");
  const personal = await options.store.ensurePersonalOrganization(account);
  if (account.id === "local" || account.role === "owner") {
    await options.store.backfillOrganization(personal.id);
  }

  const requested = options.headerOrgId?.trim() || account.activeOrganizationId || personal.id;
  const membership = await options.store.getOrganizationMember(requested, account.id);
  const organizationId = membership ? requested : personal.id;
  const org = await options.store.getOrganization(organizationId);
  const member = await options.store.getOrganizationMember(organizationId, account.id);
  if (!org || !member) throw new StoreError(403, "forbidden", "You do not belong to that workspace.");
  const members = await options.store.listOrganizationMemberRows(org.id);
  return {
    organization: {
      ...org,
      memberCount: members.length,
      role: member.role,
      inviteCode: member.role === "owner" || member.role === "admin" ? org.inviteCode : null,
    },
    role: member.role,
  };
}

export function isOrgAdmin(role: OrganizationRole | string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export function orgScopedPath(path: string): boolean {
  if (path === "/api/health" || path.startsWith("/api/auth/")) return false;
  if (path === "/api/organizations" || path.startsWith("/api/organizations")) return false;
  return path.startsWith("/api/");
}
