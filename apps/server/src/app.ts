import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { unlink } from "node:fs/promises";
import path from "node:path";
import type { Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { Hono } from "hono";
import { openConfiguredDatabase, openSqliteHandle, type DatabaseHandle } from "@viocode/db";
import {
  CLI_AGENT_SPECS,
  RUNNER_ALLOWLIST_PROTOCOL_VERSION,
  approvalDecisionSchema,
  attachRepoSchema,
  createAgentSchema,
  createCardSchema,
  createMemorySchema,
  updateMemorySchema,
  setAgentAvatarSchema,
  upsertProjectAgentRoleSchema,
  createMessageSchema,
  toggleReactionSchema,
  createProjectGroupSchema,
  createProjectSchema,
  createReviewCommentSchema,
  createOrganizationSchema,
  createDmSchema,
  createRoomSchema,
  createTokenSchema,
  joinOrganizationSchema,
  jiraPushCommentSchema,
  loadGuardrailFile,
  loginSchema,
  promoteRoomSchema,
  registerSchema,
  searchMemorySchema,
  updateAgentSchema,
  updateCardSchema,
  updateProjectGroupSchema,
  updateProjectSchema,
  updateRoomSchema,
  updateSettingsSchema,
  updateProfileSchema,
  updateOrganizationMemberSchema,
  updateWorkflowSchema,
  activateOrganizationSchema,
  upsertEnvVarSchema,
  upsertGitIntegrationSchema,
  upsertJiraConfigSchema,
  upsertProviderSchema,
  type AuthMode,
  type GuardrailPolicy,
  type MemoryTier,
  type RoomKind,
} from "@viocode/core";
import { ZodError } from "zod";
import { commandOnPath } from "./agents/cli.js";
import { describeRegistry, createRegistry, type AgentRegistry } from "./agents/registry.js";
import {
  clearSessionCookie,
  ensureLocalUser,
  hashPassword,
  hashToken,
  newSessionToken,
  publicPath,
  resolveAuthMode,
  resolveRequestUser,
  resolveRunnerAuth,
  RUNNER_TOKEN_REJECTED,
  sessionCookie,
  sessionExpiry,
  verifyPassword,
  type AuthUser,
} from "./auth.js";
import { decryptSecret, encryptSecret, loadSecretBox, maskSecret, type SecretBox } from "./crypto.js";
import { approvePushAndPullRequest, rejectPush, syncPullRequest } from "./factory.js";
import { pushCardToJira, syncProjectTracker } from "./jira-sync.js";
import { HashEmbeddingProvider, OllamaEmbeddingProvider, OpenAiEmbeddingProvider, type EmbeddingProvider } from "./embeddings.js";
import { DEFAULT_WS_PING_INTERVAL_MS, RoomHub } from "./hub.js";
import { AgentRunQueue, LiveRunProgress } from "./agent-run-queue.js";
import { NativeIssueTracker } from "./issues.js";
import { MemoryStore } from "./memory.js";
import { mentionRecords, resolveRunTargets } from "./mentions-resolve.js";
import { filterMemoriesForViewer, memoryAllowedForViewer } from "./dm-privacy.js";
import { QdrantClient } from "./qdrant.js";
import { buildReview } from "./review.js";
import { presentCard } from "./review-ready.js";
import { startAgentRuns } from "./runner.js";
import { RunnerRegistry } from "./runner-registry.js";
import { seedIfEmpty } from "./seed.js";
import { Store, StoreError } from "./store.js";
import { ensureRunnerBundle, readRunnerInstallFile, renderInstallScript, requestOrigin, runnerBundleManifest } from "./runner-dist.js";
import { readWebFile, resolveWebFile } from "./static.js";
import { currentOrganizationId, isOrgAdmin, orgScopedPath, resolveTenant, tenantStorage, type TenantContext } from "./tenant.js";
import { avatarFileResponse, isAllowedAvatarUrl, publicAvatarPath, storeAvatarFile } from "./avatars.js";
import { fileResponse, MAX_UPLOAD_BYTES, storeUpload } from "./uploads.js";
import { attachLocalRepo, WorktreeManager } from "./worktree-manager.js";
import { presentProject, presentProjects, presentRoom, presentRooms } from "./local-paths.js";
import { clientIp, loadHostedRuntime, originAllowed, requestIsHttps, type HostedRuntime } from "./hosted.js";
import { createAuthRateLimiters } from "./rate-limit.js";
import { applySecurityHeaders } from "./security-headers.js";
import { assertSafeOptionalUrl, createGuardedFetch, type HostLookup } from "./ssrf.js";

export interface AppOptions {
  databaseFile?: string;
  databaseUrl?: string | null;
  qdrantUrl?: string | null;
  repoRoot?: string;
  syncAgents?: boolean;
  streamDelayMs?: number;
  registry?: AgentRegistry;
  webRoot?: string | null;
  materializeWorktrees?: boolean;
  handle?: DatabaseHandle;
  secretBox?: SecretBox;
  authMode?: AuthMode;
  fetchImpl?: typeof fetch;
  runners?: RunnerRegistry;
  dataDir?: string;
  hosted?: boolean;
  publicUrl?: string | null;
  allowSignup?: boolean;
  trustProxy?: boolean;
  lookupImpl?: HostLookup;
  wsPingIntervalMs?: number;
}

export interface ViocodeApp {
  app: Hono<{ Variables: { user: AuthUser; tenant: TenantContext } }>;
  store: Store;
  hub: RoomHub;
  policy: GuardrailPolicy;
  memory: MemoryStore;
  worktrees: WorktreeManager;
  runners: RunnerRegistry;
  seed: () => Promise<void>;
  attachWebSocket: (server: Server) => WebSocketServer;
  startBackgroundSync: () => () => void;
  close: () => void;
}

export function createApp(options: AppOptions = {}): ViocodeApp {
  const repoRoot = options.repoRoot ?? process.cwd();
  const dataDir = options.dataDir ?? process.env.VIOCODE_DATA_DIR ?? path.join(process.cwd(), "data");
  mkdirSync(dataDir, { recursive: true });
  const handle = options.handle ?? openSqliteHandle(options.databaseFile ?? ":memory:");
  const store = new Store(handle);
  const hub = new RoomHub();
  const runQueue = new AgentRunQueue();
  const runProgress = new LiveRunProgress();
  const wsPingIntervalMs = options.wsPingIntervalMs ?? DEFAULT_WS_PING_INTERVAL_MS;
  const policy = loadPolicy(repoRoot);
  const hostedRuntime = loadHostedRuntime(process.env, {
    hosted: options.hosted,
    publicUrl: options.publicUrl,
    allowSignup: options.allowSignup,
    trustProxy: options.trustProxy,
  });
  const hosted = hostedRuntime.hosted;
  const secretBox = options.secretBox ?? loadSecretBox(process.env, { hosted });
  const worktrees = new WorktreeManager();
  const runners = options.runners ?? new RunnerRegistry();
  const embeddings = createEmbeddingProvider();
  const qdrant = options.qdrantUrl ? new QdrantClient(options.qdrantUrl) : null;
  const memory = new MemoryStore(store, embeddings, qdrant);
  const materializeWorktrees = hosted ? false : (options.materializeWorktrees ?? false);
  const authMode = hosted ? "required" : resolveAuthMode(process.env, options.authMode);
  const fetchImpl = createGuardedFetch(options.fetchImpl ?? fetch, { hosted, lookup: options.lookupImpl });
  const rateLimiters = createAuthRateLimiters();
  const registry =
    options.registry ??
    createRegistry(
      {
        anthropic: () => providerSecret(store, secretBox, "api-anthropic", currentOrganizationId()),
        openai: async () => {
          const openai = await providerSecret(store, secretBox, "api-openai", currentOrganizationId());
          if (openai.apiKey) return openai;
          return providerSecret(store, secretBox, "api-openrouter", currentOrganizationId());
        },
        openrouter: () => providerSecret(store, secretBox, "api-openrouter", currentOrganizationId()),
      },
      fetchImpl,
    );
  const syncAgents = options.syncAgents ?? false;
  const streamDelayMs = options.streamDelayMs ?? (syncAgents ? 0 : 36);
  const webRoot = options.webRoot === undefined ? defaultWebRoot(repoRoot) : options.webRoot;
  if (!hosted) void ensureLocalUser(store);

  const app = new Hono<{ Variables: { user: AuthUser; tenant: TenantContext } }>();

  app.onError((error, c) => {
    if (error instanceof StoreError) {
      const body = { error: { code: error.code, message: error.message } };
      if (error.status === 409) return c.json(body, 409);
      if (error.status === 404) return c.json(body, 404);
      if (error.status === 403) return c.json(body, 403);
      if (error.status === 401) return c.json(body, 401);
      return c.json(body, 400);
    }
    console.error(error);
    return c.json({ error: { code: "internal", message: "Internal error" } }, 500);
  });

  app.use("*", async (c, next) => {
    const origin = c.req.header("origin");
    const https = requestIsHttps({
      publicUrl: hostedRuntime.publicUrl,
      forwardedProto: c.req.header("x-forwarded-proto"),
      trustProxy: hostedRuntime.trustProxy,
    });
    if (origin && originAllowed({ origin, hosted, publicUrl: hostedRuntime.publicUrl, hostHeader: c.req.header("host") })) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Credentials", "true");
      c.header("Access-Control-Allow-Headers", "content-type, authorization, x-viocode-org");
      c.header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
      c.header("Vary", "Origin");
    }
    if (c.req.method === "OPTIONS") {
      const headers = new Headers();
      applySecurityHeaders(headers, { hosted, https });
      headers.forEach((value, key) => c.header(key, value));
      return c.body(null, 204);
    }
    await next();
    applySecurityHeaders(c.res.headers, { hosted, https });
  });

  app.use("/api/*", async (c, next) => {
    if (publicPath(c.req.path)) {
      await next();
      return;
    }
    const user = await resolveRequestUser({
      store,
      authMode,
      cookieHeader: c.req.header("cookie"),
      authorization: c.req.header("authorization"),
    });
    if (!user) return c.json({ error: { code: "unauthorized", message: "Sign in required." } }, 401);
    c.set("user", user);
    if (!orgScopedPath(c.req.path) && !c.req.path.startsWith("/api/organizations")) {
      await next();
      return;
    }
    try {
      const tenant = await resolveTenant({
        store,
        user,
        headerOrgId: c.req.header("x-viocode-org"),
      });
      c.set("tenant", tenant);
      await tenantStorage.run(tenant, () => next());
    } catch (error) {
      if (error instanceof StoreError) {
        return c.json({ error: { code: error.code, message: error.message } }, error.status === 401 ? 401 : 403);
      }
      throw error;
    }
  });

  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      service: "viocode",
      version: "0.3.0",
      dialect: handle.dialect,
      qdrant: Boolean(options.qdrantUrl),
      authMode,
      hosted,
      allowSignup: hostedRuntime.allowSignup,
      publicUrl: hostedRuntime.publicUrl,
    }),
  );

  app.get("/api/auth/status", (c) =>
    c.json({
      authMode,
      hosted,
      allowSignup: hostedRuntime.allowSignup,
      publicUrl: hostedRuntime.publicUrl,
    }),
  );

  app.post("/api/auth/register", async (c) => {
    if (!hostedRuntime.allowSignup) {
      return c.json({ error: { code: "signup_closed", message: "Public sign-up is closed." } }, 403);
    }
    const limited = limitAuth(c, rateLimiters.register, hostedRuntime, "register");
    if (limited) return limited;
    const parsed = registerSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const password = hashPassword(parsed.data.password);
    const handle = (parsed.data.handle ?? parsed.data.email.split("@")[0] ?? "user").toLowerCase();
    const users = await store.listUsers();
    const role = users.filter((user) => user.id !== "local").length === 0 ? "owner" : "member";
    const user = await store.createUser({
      email: parsed.data.email,
      handle,
      displayName: parsed.data.displayName,
      passwordHash: password.hash,
      passwordSalt: password.salt,
      role,
    });
    await store.ensurePersonalOrganization(user);
    const token = newSessionToken();
    await store.createSession({ userId: user.id, tokenHash: hashToken(token), kind: "cookie", expiresAt: sessionExpiry() });
    c.header("Set-Cookie", sessionCookie(token, undefined, cookieSecure(c, hostedRuntime)));
    return c.json({ user, authMode, hosted, allowSignup: hostedRuntime.allowSignup, publicUrl: hostedRuntime.publicUrl }, 201);
  });

  app.post("/api/auth/login", async (c) => {
    const limited = limitAuth(c, rateLimiters.login, hostedRuntime, "login");
    if (limited) return limited;
    const parsed = loginSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const byHandle = await lookupLogin(store, parsed.data.email);
    if (!byHandle || !verifyPassword(parsed.data.password, byHandle.passwordSalt, byHandle.passwordHash)) {
      return c.json({ error: { code: "unauthorized", message: "Invalid email or password." } }, 401);
    }
    const token = newSessionToken();
    await store.createSession({ userId: byHandle.id, tokenHash: hashToken(token), kind: "cookie", expiresAt: sessionExpiry() });
    c.header("Set-Cookie", sessionCookie(token, undefined, cookieSecure(c, hostedRuntime)));
    const { passwordHash: _hash, passwordSalt: _salt, ...user } = byHandle;
    return c.json({ user, authMode, hosted, allowSignup: hostedRuntime.allowSignup, publicUrl: hostedRuntime.publicUrl });
  });

  app.post("/api/auth/logout", async (c) => {
    const user = await resolveRequestUser({
      store,
      authMode: "required",
      cookieHeader: c.req.header("cookie"),
      authorization: c.req.header("authorization"),
    });
    const token = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? cookieToken(c.req.header("cookie"));
    if (token) await store.deleteSessionByTokenHash(hashToken(token));
    c.header("Set-Cookie", clearSessionCookie(cookieSecure(c, hostedRuntime)));
    return c.json({ ok: true, userId: user?.id ?? null });
  });

  app.get("/api/auth/me", async (c) => {
    const user = await resolveRequestUser({
      store,
      authMode,
      cookieHeader: c.req.header("cookie"),
      authorization: c.req.header("authorization"),
    });
    if (!user) return c.json({ error: { code: "unauthorized", message: "Sign in required." } }, 401);
    const account = await store.getUser(user.id);
    return c.json({
      user: account ?? user,
      authMode,
      hosted,
      allowSignup: hostedRuntime.allowSignup,
      publicUrl: hostedRuntime.publicUrl,
    });
  });

  app.patch("/api/auth/me", async (c) => {
    const user = await resolveRequestUser({
      store,
      authMode,
      cookieHeader: c.req.header("cookie"),
      authorization: c.req.header("authorization"),
    });
    if (!user) return c.json({ error: { code: "unauthorized", message: "Sign in required." } }, 401);
    const parsed = updateProfileSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const updated = await store.updateUser(user.id, parsed.data);
    return c.json({
      user: updated,
      authMode,
      hosted,
      allowSignup: hostedRuntime.allowSignup,
      publicUrl: hostedRuntime.publicUrl,
    });
  });

  app.post("/api/auth/tokens", async (c) => {
    const parsed = createTokenSchema.safeParse((await readJson(c)) ?? {});
    if (!parsed.success) return invalid(c, parsed.error);
    const user = await resolveRequestUser({
      store,
      authMode,
      cookieHeader: c.req.header("cookie"),
      authorization: c.req.header("authorization"),
    });
    if (!user) return c.json({ error: { code: "unauthorized", message: "Sign in required." } }, 401);
    const tenant = await resolveTenant({
      store,
      user,
      headerOrgId: c.req.header("x-viocode-org"),
    });
    const token = newSessionToken();
    await store.createSession({
      userId: user.id,
      tokenHash: hashToken(token),
      kind: "bearer",
      organizationId: tenant.organization.id,
      expiresAt: sessionExpiry(),
    });
    return c.json({ token, tokenType: "Bearer", user, organizationId: tenant.organization.id }, 201);
  });

  app.get("/api/agents", async (c) => c.json(await describeRegistry(registry)));

  app.get("/api/runners", (c) =>
    c.json(runners.list(c.get("tenant").organization.id, hosted ? c.get("user").id : undefined)),
  );

  app.get("/api/runners/folders", async (c) => {
    const runnerUserId = hosted ? c.get("user").id : undefined;
    const inspected = await runners.inspect({
      organizationId: c.get("tenant").organization.id,
      userId: runnerUserId,
    });
    if (!inspected) {
      return c.json({ error: { code: "not_configured", message: "Connect a runner on your computer to list folders." } }, 409);
    }
    return c.json({
      allowedFolders: inspected.allowedFolders,
      repos: inspected.repos,
      needsUpgrade: Boolean((runners.findOnline(c.get("tenant").organization.id, runnerUserId)?.protocolVersion ?? 0) < RUNNER_ALLOWLIST_PROTOCOL_VERSION),
    });
  });

  app.post("/api/runners/inspect-path", async (c) => {
    const body = (await readJson(c)) as { path?: unknown };
    const requested = typeof body.path === "string" ? body.path.trim() : "";
    if (!requested) return c.json({ error: { code: "invalid", message: "path is required." } }, 400);
    try {
      const inspected = await runners.inspect({
        organizationId: c.get("tenant").organization.id,
        userId: hosted ? c.get("user").id : undefined,
        path: requested,
      });
      if (!inspected) {
        if (!hosted && existsSync(path.resolve(requested))) {
          return c.json({
            ok: true,
            inspection: {
              path: requested,
              resolvedPath: path.resolve(requested),
              exists: true,
              isDirectory: true,
              isGitRepo: existsSync(path.join(path.resolve(requested), ".git")),
              allowed: true,
              message: null,
            },
          });
        }
        return c.json(
          { error: { code: "not_configured", message: "Connect a runner on your computer to validate this folder." } },
          409,
        );
      }
      return c.json(inspected);
    } catch (error) {
      return c.json(
        { error: { code: "invalid", message: error instanceof Error ? error.message : "Could not validate that folder." } },
        400,
      );
    }
  });

  app.get("/api/organizations", async (c) => {
    return c.json(await store.listOrganizationsForUser(c.get("user").id));
  });

  app.post("/api/organizations", async (c) => {
    const parsed = createOrganizationSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const created = await store.createOrganization({
      name: parsed.data.name,
      kind: "organization",
      createdByUserId: c.get("user").id,
    });
    await store.setActiveOrganization(c.get("user").id, created.id);
    const listed = (await store.listOrganizationsForUser(c.get("user").id)).find((org) => org.id === created.id);
    return c.json(listed ?? { ...created, memberCount: 1, role: "owner" }, 201);
  });

  app.post("/api/organizations/join", async (c) => {
    const parsed = joinOrganizationSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const limited = limitAuth(c, rateLimiters.invite, hostedRuntime, "invite");
    if (limited) return limited;
    const org = await store.getOrganizationByName(parsed.data.name);
    if (!org || org.inviteCode !== parsed.data.code) {
      return c.json({ error: { code: "not_found", message: "No organization matches that name and invite code." } }, 404);
    }
    await store.addOrganizationMember(org.id, c.get("user").id, "member");
    await store.setActiveOrganization(c.get("user").id, org.id);
    const listed = (await store.listOrganizationsForUser(c.get("user").id)).find((item) => item.id === org.id);
    return c.json(listed ?? org);
  });

  app.post("/api/organizations/active", async (c) => {
    const parsed = activateOrganizationSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const member = await store.getOrganizationMember(parsed.data.organizationId, c.get("user").id);
    if (!member) return c.json({ error: { code: "forbidden", message: "You do not belong to that workspace." } }, 403);
    await store.setActiveOrganization(c.get("user").id, parsed.data.organizationId);
    const listed = (await store.listOrganizationsForUser(c.get("user").id)).find((org) => org.id === parsed.data.organizationId);
    return c.json(listed);
  });

  app.post("/api/organizations/:orgId/invite-code", async (c) => {
    const orgId = c.req.param("orgId");
    const member = await store.getOrganizationMember(orgId, c.get("user").id);
    if (!member) return missing(c, "Organization not found.");
    if (member.role !== "owner" && member.role !== "admin") {
      return c.json({ error: { code: "forbidden", message: "Only owners and admins can regenerate the invite code." } }, 403);
    }
    const inviteCode = await store.regenerateInviteCode(orgId);
    return c.json({ inviteCode });
  });

  app.get("/api/organizations/:orgId/members", async (c) => {
    const orgId = c.req.param("orgId");
    const member = await store.getOrganizationMember(orgId, c.get("user").id);
    if (!member) return missing(c, "Organization not found.");
    return c.json(await store.listOrganizationMembers(orgId));
  });

  app.patch("/api/organizations/:orgId/members/:userId", async (c) => {
    const orgId = c.req.param("orgId");
    const targetUserId = c.req.param("userId");
    const actor = await store.getOrganizationMember(orgId, c.get("user").id);
    if (!actor) return missing(c, "Organization not found.");
    if (!isOrgAdmin(actor.role)) {
      return c.json({ error: { code: "forbidden", message: "Only owners and admins can change member roles." } }, 403);
    }
    const parsed = updateOrganizationMemberSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const target = await store.getOrganizationMember(orgId, targetUserId);
    if (!target) return missing(c, "Member not found.");
    if (target.role === "owner") {
      return c.json({ error: { code: "forbidden", message: "The organization owner cannot be changed." } }, 403);
    }
    const nextRole = parsed.data.role;
    if (isOrgAdmin(target.role) && nextRole === "member") {
      const admins = await store.countOrganizationAdmins(orgId);
      if (admins <= 1) {
        return c.json({ error: { code: "forbidden", message: "The last admin cannot be demoted." } }, 403);
      }
    }
    await store.setOrganizationMemberRole(orgId, targetUserId, nextRole);
    const members = await store.listOrganizationMembers(orgId);
    return c.json(members.find((item) => item.userId === targetUserId) ?? members);
  });

  app.delete("/api/organizations/:orgId/members/:userId", async (c) => {
    const orgId = c.req.param("orgId");
    const targetUserId = c.req.param("userId");
    const actor = await store.getOrganizationMember(orgId, c.get("user").id);
    if (!actor) return missing(c, "Organization not found.");
    if (!isOrgAdmin(actor.role)) {
      return c.json({ error: { code: "forbidden", message: "Only owners and admins can remove members." } }, 403);
    }
    const target = await store.getOrganizationMember(orgId, targetUserId);
    if (!target) return missing(c, "Member not found.");
    if (target.role === "owner") {
      return c.json({ error: { code: "forbidden", message: "The organization owner cannot be removed." } }, 403);
    }
    if (isOrgAdmin(target.role)) {
      const admins = await store.countOrganizationAdmins(orgId);
      if (admins <= 1) {
        return c.json({ error: { code: "forbidden", message: "The last admin cannot be removed." } }, 403);
      }
    }
    await store.removeOrganizationMember(orgId, targetUserId);
    const account = await store.getUser(targetUserId);
    if (account?.activeOrganizationId === orgId) {
      const personal = await store.ensurePersonalOrganization(account);
      await store.setActiveOrganization(targetUserId, personal.id);
    }
    hub.disconnectMember(targetUserId, orgId);
    runners.disconnectMember(targetUserId, orgId);
    return c.json({ ok: true });
  });

  app.get("/api/settings", async (c) => {
    const settings = await store.getSettings(c.get("tenant").organization.id);
    const controlPlaneUrl = hosted && hostedRuntime.publicUrl ? hostedRuntime.publicUrl : settings.controlPlaneUrl;
    const secretWarning = hosted || !isOrgAdmin(c.get("tenant").role) ? null : secretBox.warning;
    return c.json({ ...settings, controlPlaneUrl, secretWarning, hosted, publicUrl: hostedRuntime.publicUrl });
  });

  app.patch("/api/settings", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can change organization settings.");
    if (denied) return denied;
    const parsed = updateSettingsSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    if (hosted && parsed.data.controlPlaneUrl && hostedRuntime.publicUrl && parsed.data.controlPlaneUrl.replace(/\/$/, "") !== hostedRuntime.publicUrl) {
      return c.json({ error: { code: "invalid", message: "Hosted mode uses the public app URL. The control plane URL cannot be changed." } }, 400);
    }
    try {
      await assertSafeOptionalUrl(parsed.data.ollamaBaseUrl, { hosted, lookup: options.lookupImpl });
    } catch (error) {
      return c.json({ error: { code: "invalid", message: error instanceof Error ? error.message : "Invalid URL." } }, 400);
    }
    const settings = await store.updateSettings(
      hosted ? { ...parsed.data, controlPlaneUrl: hostedRuntime.publicUrl ?? parsed.data.controlPlaneUrl } : parsed.data,
      c.get("tenant").organization.id,
    );
    return c.json({ ...settings, secretWarning: hosted ? null : secretBox.warning, hosted, publicUrl: hostedRuntime.publicUrl });
  });

  app.get("/api/providers", async (c) => {
    const rows = await store.listProviders(c.get("tenant").organization.id);
    const admin = isOrgAdmin(c.get("tenant").role);
    return c.json(
      rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        label: row.label,
        enabled: row.enabled,
        baseUrl: admin ? row.baseUrl : null,
        model: row.model,
        hasSecret: row.hasSecret,
        secretPreview: admin && row.encryptedSecret ? maskSecret(decryptSecret(row.encryptedSecret, secretBox.key)) : null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })),
    );
  });

  app.put("/api/providers", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can change provider credentials.");
    if (denied) return denied;
    const parsed = upsertProviderSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    try {
      await assertSafeOptionalUrl(parsed.data.baseUrl, { hosted, lookup: options.lookupImpl });
    } catch (error) {
      return c.json({ error: { code: "invalid", message: error instanceof Error ? error.message : "Invalid URL." } }, 400);
    }
    const encryptedSecret =
      parsed.data.secret === undefined
        ? undefined
        : parsed.data.secret
          ? encryptSecret(parsed.data.secret, secretBox.key)
          : null;
    const saved = await store.upsertProvider(
      {
        ...parsed.data,
        encryptedSecret,
        secretPreview: parsed.data.secret ? maskSecret(parsed.data.secret) : parsed.data.secret === null ? null : undefined,
      },
      c.get("tenant").organization.id,
    );
    return c.json(saved);
  });

  app.get("/api/providers/detect", async (c) => {
    const remote = runners.detectedClis(c.get("tenant").organization.id, hosted ? c.get("user").id : undefined);
    const detected = [];
    for (const spec of CLI_AGENT_SPECS) {
      const remoteAvailable =
        spec.command === "claude" ? remote.claude : spec.command === "codex" ? remote.codex : remote.opencode;
      detected.push({
        id: spec.id,
        label: spec.label,
        command: spec.command,
        available: hosted ? remoteAvailable : (await commandOnPath(spec.command)) || remoteAvailable,
      });
    }
    return c.json(detected);
  });

  app.get("/api/agent-profiles", async (c) =>
    c.json(
      await Promise.all(
        (await store.listAgents(c.get("tenant").organization.id)).map((agent) =>
          publicAgent(store, secretBox, agent, isOrgAdmin(c.get("tenant").role)),
        ),
      ),
    ),
  );

  app.post("/api/agent-profiles", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can create agents.");
    if (denied) return denied;
    const parsed = createAgentSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    return c.json(await publicAgent(store, secretBox, await store.createAgent(parsed.data, c.get("tenant").organization.id), true), 201);
  });

  app.get("/api/agent-profiles/:agentId", async (c) => {
    const agent = await requireAgent(store, c.get("tenant").organization.id, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    return c.json(await publicAgent(store, secretBox, agent, isOrgAdmin(c.get("tenant").role)));
  });

  app.patch("/api/agent-profiles/:agentId", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can edit agents.");
    if (denied) return denied;
    const parsed = updateAgentSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const agent = await requireAgent(store, c.get("tenant").organization.id, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    return c.json(await publicAgent(store, secretBox, await store.updateAgent(agent.id, parsed.data), true));
  });

  app.delete("/api/agent-profiles/:agentId", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can delete agents.");
    if (denied) return denied;
    const agent = await requireAgent(store, c.get("tenant").organization.id, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    await store.deleteAgent(agent.id);
    return c.json({ ok: true });
  });

  app.put("/api/agent-profiles/:agentId/env", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can change agent environment variables.");
    if (denied) return denied;
    const parsed = upsertEnvVarSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const agent = await requireAgent(store, c.get("tenant").organization.id, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    const saved = await store.upsertEnvVar(
      agent.id,
      parsed.data.key,
      encryptSecret(parsed.data.value, secretBox.key),
      maskSecret(parsed.data.value),
    );
    return c.json(saved);
  });

  app.delete("/api/agent-profiles/:agentId/env/:key", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can change agent environment variables.");
    if (denied) return denied;
    const agent = await requireAgent(store, c.get("tenant").organization.id, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    await store.deleteEnvVar(agent.id, c.req.param("key"));
    return c.json({ ok: true });
  });

  app.post("/api/agent-profiles/:agentId/avatar", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can edit agents.");
    if (denied) return denied;
    const agent = await requireAgent(store, c.get("tenant").organization.id, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    const contentType = c.req.header("content-type") ?? "";
    try {
      if (contentType.includes("application/json")) {
        const parsed = setAgentAvatarSchema.safeParse(await readJson(c));
        if (!parsed.success) return invalid(c, parsed.error);
        if (!isAllowedAvatarUrl(parsed.data.avatarUrl, hosted)) {
          return c.json({ error: { code: "invalid", message: "Avatar URL must be http(s) or an uploaded image path." } }, 400);
        }
        if (hosted && /^https?:\/\//i.test(parsed.data.avatarUrl)) {
          try {
            await assertSafeOptionalUrl(parsed.data.avatarUrl, { hosted, lookup: options.lookupImpl });
          } catch (error) {
            return c.json({ error: { code: "invalid", message: error instanceof Error ? error.message : "Invalid avatar URL." } }, 400);
          }
        }
        const updated = await store.setAgentAvatar(agent.id, parsed.data.avatarUrl);
        return c.json(await publicAgent(store, secretBox, updated, true));
      }
      const body = await c.req.parseBody();
      const file = body.file;
      if (!file || typeof file === "string") {
        return c.json({ error: { code: "invalid", message: "A file or avatarUrl is required." } }, 400);
      }
      const bytes = Buffer.from(await file.arrayBuffer());
      await storeAvatarFile({
        dataDir,
        agentId: agent.id,
        filename: file.name || "avatar",
        mimeType: file.type || "application/octet-stream",
        bytes,
      });
      const updated = await store.setAgentAvatar(agent.id, publicAvatarPath(agent.id, Date.now()));
      return c.json(await publicAgent(store, secretBox, updated, true));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not store the avatar.";
      return c.json({ error: { code: "invalid", message } }, 400);
    }
  });

  app.get("/api/agent-profiles/:agentId/avatar", async (c) => {
    const agent = await requireAgent(store, c.get("tenant").organization.id, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    if (agent.avatarUrl && /^https?:\/\//i.test(agent.avatarUrl)) {
      if (hosted) {
        try {
          await assertSafeOptionalUrl(agent.avatarUrl, { hosted, lookup: options.lookupImpl });
        } catch {
          return missing(c, "Avatar not found.");
        }
      }
      return c.redirect(agent.avatarUrl);
    }
    return avatarFileResponse({ dataDir, agentId: agent.id, rangeHeader: c.req.header("range") });
  });

  app.delete("/api/agent-profiles/:agentId/avatar", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can edit agents.");
    if (denied) return denied;
    const agent = await requireAgent(store, c.get("tenant").organization.id, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    const updated = await store.setAgentAvatar(agent.id, null);
    return c.json(await publicAgent(store, secretBox, updated, true));
  });

  app.get("/api/agent-profiles/:agentId/memories", async (c) => {
    const agent = await requireAgent(store, c.get("tenant").organization.id, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    const tier = parseTier(c.req.query("tier"));
    const rows = await filterMemoriesForViewer(
      store,
      await memory.list({ agentId: agent.id, organizationId: c.get("tenant").organization.id, tier }),
      c.get("user").id,
    );
    return c.json(tier ? rows : rows.filter((row) => row.tier !== "collective"));
  });

  app.post("/api/agent-profiles/:agentId/memories", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can change agent memories.");
    if (denied) return denied;
    const agent = await requireAgent(store, c.get("tenant").organization.id, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    const parsed = createMemorySchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const tier = parsed.data.tier ?? "memory";
    if (tier === "collective") {
      return c.json({ error: { code: "invalid", message: "Use /api/collective-consciousness for shared memories." } }, 400);
    }
    if (parsed.data.sourceRoomId) {
      const source = await store.getRoom(parsed.data.sourceRoomId);
      if (source?.kind === "dm") {
        return c.json({ error: { code: "invalid", message: "Direct message content cannot be saved to shared memory." } }, 400);
      }
    }
    const user = c.get("user");
    return c.json(
      await memory.add({
        ...parsed.data,
        tier,
        agentId: agent.id,
        organizationId: c.get("tenant").organization.id,
        contributorType: "user",
        contributorId: user.id,
        contributorName: user.displayName,
      }),
      201,
    );
  });

  app.post("/api/agent-profiles/:agentId/memories/search", async (c) => {
    const agent = await requireAgent(store, c.get("tenant").organization.id, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    const parsed = searchMemorySchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    return c.json(
      await filterMemoriesForViewer(
        store,
        await memory.search(
          parsed.data.query,
          {
            agentId: agent.id,
            projectId: parsed.data.projectId,
            organizationId: c.get("tenant").organization.id,
            tier: parsed.data.tier ?? "memory",
          },
          parsed.data.limit ?? 8,
        ),
        c.get("user").id,
      ),
    );
  });

  app.patch("/api/memories/:memoryId", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can change agent memories.");
    if (denied) return denied;
    const existing = await store.getMemory(c.req.param("memoryId"));
    if (!existing || existing.organizationId !== c.get("tenant").organization.id) return missing(c, "Memory not found.");
    if (!(await memoryAllowedForViewer(store, existing, c.get("user").id))) return missing(c, "Memory not found.");
    const parsed = updateMemorySchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    return c.json(await memory.update(existing.id, parsed.data));
  });

  app.delete("/api/memories/:memoryId", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can change agent memories.");
    if (denied) return denied;
    const existing = await store.getMemory(c.req.param("memoryId"));
    if (!existing || existing.organizationId !== c.get("tenant").organization.id) return missing(c, "Memory not found.");
    if (!(await memoryAllowedForViewer(store, existing, c.get("user").id))) return missing(c, "Memory not found.");
    await memory.remove(c.req.param("memoryId"));
    return c.json({ ok: true });
  });

  app.get("/api/collective-consciousness", async (c) => {
    const organizationId = c.get("tenant").organization.id;
    const query = c.req.query("q")?.trim();
    if (query) {
      return c.json(await filterMemoriesForViewer(store, await memory.search(query, { organizationId, tier: "collective" }, 20), c.get("user").id));
    }
    return c.json(await filterMemoriesForViewer(store, await memory.list({ organizationId, tier: "collective" }), c.get("user").id));
  });

  app.post("/api/collective-consciousness", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can change shared memories.");
    if (denied) return denied;
    const parsed = createMemorySchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    if (parsed.data.sourceRoomId) {
      const source = await store.getRoom(parsed.data.sourceRoomId);
      if (source?.kind === "dm") {
        return c.json({ error: { code: "invalid", message: "Direct message content cannot be saved to shared memory." } }, 400);
      }
    }
    const user = c.get("user");
    return c.json(
      await memory.add({
        ...parsed.data,
        tier: "collective",
        agentId: null,
        scope: "project",
        organizationId: c.get("tenant").organization.id,
        contributorType: "user",
        contributorId: user.id,
        contributorName: user.displayName,
      }),
      201,
    );
  });

  app.patch("/api/collective-consciousness/:memoryId", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can change shared memories.");
    if (denied) return denied;
    const existing = await store.getMemory(c.req.param("memoryId"));
    if (!existing || existing.organizationId !== c.get("tenant").organization.id || existing.tier !== "collective") {
      return missing(c, "Memory not found.");
    }
    const parsed = updateMemorySchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    return c.json(await memory.update(existing.id, parsed.data));
  });

  app.delete("/api/collective-consciousness/:memoryId", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can change shared memories.");
    if (denied) return denied;
    const existing = await store.getMemory(c.req.param("memoryId"));
    if (!existing || existing.organizationId !== c.get("tenant").organization.id || existing.tier !== "collective") {
      return missing(c, "Memory not found.");
    }
    await memory.remove(existing.id);
    return c.json({ ok: true });
  });

  app.get("/api/project-groups", async (c) => c.json(await store.listProjectGroups(c.get("tenant").organization.id)));

  app.post("/api/project-groups", async (c) => {
    const parsed = createProjectGroupSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const group = await store.createProjectGroup(c.get("tenant").organization.id, parsed.data);
    return c.json(group, 201);
  });

  app.patch("/api/project-groups/:groupId", async (c) => {
    const parsed = updateProjectGroupSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const group = await store.getProjectGroup(c.req.param("groupId"));
    if (!group || group.organizationId !== c.get("tenant").organization.id) return missing(c, "Group not found.");
    return c.json(await store.updateProjectGroup(group.id, parsed.data));
  });

  app.delete("/api/project-groups/:groupId", async (c) => {
    const group = await store.getProjectGroup(c.req.param("groupId"));
    if (!group || group.organizationId !== c.get("tenant").organization.id) return missing(c, "Group not found.");
    await store.deleteProjectGroup(group.id);
    return c.json({ ok: true });
  });

  app.get("/api/projects", async (c) =>
    c.json(await presentProjects(store, await store.listProjects(c.get("tenant").organization.id), c.get("user").id, hosted)),
  );

  app.post("/api/projects", async (c) => {
    const parsed = createProjectSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    if (parsed.data.repoRoot) {
      const checked = await validateUserFolder({
        runners,
        hosted,
        organizationId: c.get("tenant").organization.id,
        userId: c.get("user").id,
        folder: parsed.data.repoRoot,
        requireGit: false,
      });
      if (!checked.ok) return c.json({ error: { code: "invalid", message: checked.message } }, 400);
    }
    const project = await store.createProject(
      hosted ? { ...parsed.data, repoRoot: null } : parsed.data,
      c.get("tenant").organization.id,
    );
    await store.addProjectMember(project.id, c.get("user").id, "owner");
    if (parsed.data.repoRoot) await store.setUserProjectPath(c.get("user").id, project.id, parsed.data.repoRoot);
    return c.json(await presentProject(store, (await store.getProject(project.id)) ?? project, c.get("user").id, hosted), 201);
  });

  app.get("/api/projects/:projectId", async (c) => {
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    return c.json(await presentProject(store, project, c.get("user").id, hosted));
  });

  app.patch("/api/projects/:projectId", async (c) => {
    const parsed = updateProjectSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    if (parsed.data.repoRoot) {
      const checked = await validateUserFolder({
        runners,
        hosted,
        organizationId: c.get("tenant").organization.id,
        userId: c.get("user").id,
        folder: parsed.data.repoRoot,
        requireGit: false,
      });
      if (!checked.ok) return c.json({ error: { code: "invalid", message: checked.message } }, 400);
    }
    if (parsed.data.repoRoot !== undefined) {
      await store.setUserProjectPath(c.get("user").id, project.id, parsed.data.repoRoot);
    }
    const patch = hosted ? { ...parsed.data, repoRoot: undefined } : parsed.data;
    const updated = Object.keys(patch).length > 0 ? await store.updateProject(project.id, patch) : project;
    return c.json(await presentProject(store, updated, c.get("user").id, hosted));
  });

  app.delete("/api/projects/:projectId", async (c) => {
    const denied = requireOrgAdmin(c, "Only owners and admins can delete a board.");
    if (denied) return denied;
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    await store.cancelRunningRunsForProject(project.id);
    const attachmentPaths = await store.listProjectAttachmentPaths(project.id);
    await store.deleteProject(project.id);
    for (const storagePath of attachmentPaths) {
      await unlink(storagePath).catch(() => undefined);
    }
    return c.json({ ok: true });
  });

  app.post("/api/projects/:projectId/attach-repo", async (c) => {
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const parsed = attachRepoSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const requested = parsed.data.repoPath;
    const checked = await validateUserFolder({
      runners,
      hosted,
      organizationId: c.get("tenant").organization.id,
      userId: c.get("user").id,
      folder: requested,
      requireGit: true,
    });
    if (!checked.ok) return c.json({ error: { code: "invalid", message: checked.message } }, 400);
    const savedPath = checked.resolvedPath ?? requested;
    await store.setUserProjectPath(c.get("user").id, project.id, savedPath);
    if (!hosted) {
      try {
        const repoRootPath = existsSync(path.resolve(requested)) ? await attachLocalRepo(requested) : savedPath;
        const updated = await store.updateProject(project.id, { repoRoot: repoRootPath });
        return c.json(await presentProject(store, updated, c.get("user").id, hosted));
      } catch (error) {
        if (checked.viaRunner) {
          return c.json(await presentProject(store, project, c.get("user").id, hosted));
        }
        const message = error instanceof Error ? error.message : "Could not attach the repository.";
        return c.json({ error: { code: "invalid", message } }, 400);
      }
    }
    return c.json(await presentProject(store, project, c.get("user").id, hosted));
  });

  app.get("/api/projects/:projectId/agent-roles", async (c) => {
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    return c.json(await store.listProjectAgentRoles(project.id));
  });

  app.put("/api/projects/:projectId/agent-roles/:agentId", async (c) => {
    const organizationId = c.get("tenant").organization.id;
    const project = await requireProject(store, organizationId, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const agent = await requireAgent(store, organizationId, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    const parsed = upsertProjectAgentRoleSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    return c.json(
      await store.upsertProjectAgentRole({
        organizationId,
        projectId: project.id,
        agentId: agent.id,
        role: parsed.data.role,
        responsibilities: parsed.data.responsibilities,
      }),
    );
  });

  app.delete("/api/projects/:projectId/agent-roles/:agentId", async (c) => {
    const organizationId = c.get("tenant").organization.id;
    const project = await requireProject(store, organizationId, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const agent = await requireAgent(store, organizationId, c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    try {
      await store.deleteProjectAgentRole(project.id, agent.id);
    } catch (error) {
      if (!(error instanceof StoreError) || error.status !== 404) throw error;
    }
    return c.json({ ok: true });
  });

  app.get("/api/projects/:projectId/board", async (c) => {
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const limitRaw = c.req.query("limit");
    const offsetRaw = c.req.query("offset");
    const status = c.req.query("status")?.trim() || undefined;
    const q = c.req.query("q")?.trim() || undefined;
    const limitsRaw = c.req.query("limits")?.trim();
    const limit = limitRaw ? Number(limitRaw) : undefined;
    const offset = offsetRaw ? Number(offsetRaw) : undefined;
    if (limitRaw && (!Number.isFinite(limit) || (limit ?? 0) < 1)) {
      return c.json({ error: { code: "invalid", message: "limit must be a positive number." } }, 400);
    }
    if (offsetRaw && (!Number.isFinite(offset) || (offset ?? 0) < 0)) {
      return c.json({ error: { code: "invalid", message: "offset must be zero or a positive number." } }, 400);
    }
    const limits: Record<string, number> = {};
    if (limitsRaw) {
      for (const part of limitsRaw.split(",")) {
        const [key, value] = part.split(":");
        const count = Number(value);
        if (!key || !Number.isFinite(count) || count < 1) {
          return c.json({ error: { code: "invalid", message: "limits must look like status:count." } }, 400);
        }
        limits[key] = count;
      }
    }
    const board = await store.board(project.id, {
      limit: limit ? Math.min(Math.floor(limit), 200) : undefined,
      offset: offset != null ? Math.floor(offset) : undefined,
      status,
      q,
      limits: Object.keys(limits).length > 0 ? limits : undefined,
    });
    if (!hosted && project.repoRoot) {
      for (const column of board.columns) {
        for (const card of column.cards) {
          const worktreePath = worktrees.resolveWorktreePath(project.repoRoot, card);
          if (!existsSync(worktreePath)) continue;
          try {
            const diff = await worktrees.diff(worktreePath);
            card.additions = diff.files.reduce((sum, file) => sum + file.additions, 0);
            card.deletions = diff.files.reduce((sum, file) => sum + file.deletions, 0);
          } catch {
            card.additions = null;
            card.deletions = null;
          }
        }
      }
    }
    return c.json(board);
  });

  app.get("/api/projects/:projectId/workflow", async (c) => {
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    return c.json(await store.listWorkflow(project.id));
  });

  app.put("/api/projects/:projectId/workflow", async (c) => {
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const parsed = updateWorkflowSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    return c.json(await store.saveWorkflow(project.id, parsed.data));
  });

  app.get("/api/projects/:projectId/issues", async (c) => {
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const tracker = new NativeIssueTracker(store, project.id);
    return c.json(await tracker.list());
  });

  app.post("/api/projects/:projectId/sync", async (c) => {
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    try {
      return c.json(await syncProjectTracker({ store, secretBox, projectId: project.id, fetchImpl, allowEnvFallback: !hosted }));
    } catch (error) {
      const status = (error as { status?: number }).status;
      const code = (error as { code?: string }).code;
      const message = error instanceof Error ? error.message : "Jira sync failed.";
      if (status === 409) {
        return c.json({ error: { code: code ?? "not_configured", message } }, 409);
      }
      return c.json({ error: { code: "sync_failed", message } }, 400);
    }
  });

  app.get("/api/projects/:projectId/git", async (c) => {
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const integration = await store.getGitIntegration(project.id);
    if (!integration) return c.json(null);
    const { encryptedToken: _token, ...publicRow } = integration;
    if (integration.encryptedToken) {
      publicRow.tokenPreview = maskSecret(decryptSecret(integration.encryptedToken, secretBox.key));
    }
    return c.json(publicRow);
  });

  app.put("/api/projects/:projectId/git", async (c) => {
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const parsed = upsertGitIntegrationSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    try {
      await assertSafeOptionalUrl(parsed.data.baseUrl, { hosted, lookup: options.lookupImpl });
    } catch (error) {
      return c.json({ error: { code: "invalid", message: error instanceof Error ? error.message : "Invalid URL." } }, 400);
    }
    const encryptedToken =
      parsed.data.token === undefined ? undefined : parsed.data.token ? encryptSecret(parsed.data.token, secretBox.key) : null;
    const saved = await store.upsertGitIntegration(project.id, {
      ...parsed.data,
      encryptedToken,
      tokenPreview: parsed.data.token ? maskSecret(parsed.data.token) : parsed.data.token === null ? null : undefined,
    });
    await store.updateProject(project.id, { gitProvider: parsed.data.provider });
    return c.json(saved);
  });

  app.get("/api/projects/:projectId/jira", async (c) => {
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const config = await store.getJiraConfig(project.id);
    if (!config) return c.json(null);
    const { encryptedToken: _token, ...publicRow } = config;
    if (config.encryptedToken) publicRow.tokenPreview = maskSecret(decryptSecret(config.encryptedToken, secretBox.key));
    return c.json(publicRow);
  });

  app.put("/api/projects/:projectId/jira", async (c) => {
    const project = await requireProject(store, c.get("tenant").organization.id, c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const parsed = upsertJiraConfigSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    try {
      await assertSafeOptionalUrl(parsed.data.baseUrl, { hosted, lookup: options.lookupImpl });
    } catch (error) {
      return c.json({ error: { code: "invalid", message: error instanceof Error ? error.message : "Invalid URL." } }, 400);
    }
    const encryptedToken =
      parsed.data.token === undefined ? undefined : parsed.data.token ? encryptSecret(parsed.data.token, secretBox.key) : null;
    const saved = await store.upsertJiraConfig(project.id, {
      ...parsed.data,
      encryptedToken,
      tokenPreview: parsed.data.token ? maskSecret(parsed.data.token) : parsed.data.token === null ? null : undefined,
    });
    if (saved.enabled) await store.updateProject(project.id, { issueTracker: "jira" });
    return c.json(saved);
  });

  app.post("/api/cards", async (c) => {
    const parsed = createCardSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const project = await requireProject(store, c.get("tenant").organization.id, parsed.data.projectId);
    if (!project) return missing(c, "Project not found.");
    const card = await store.createCard(parsed.data);
    hub.publish(card.roomId, { type: "card", action: "created", card });
    return c.json(card, 201);
  });

  app.get("/api/cards/:cardId", async (c) => {
    const card = await requireCard(store, c.get("tenant").organization.id, c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    return c.json(await presentCard(store, card));
  });

  app.patch("/api/cards/:cardId", async (c) => {
    const parsed = updateCardSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const existing = await requireCard(store, c.get("tenant").organization.id, c.req.param("cardId"));
    if (!existing) return missing(c, "Card not found.");
    const card = await presentCard(store, await store.updateCard(existing.id, parsed.data));
    hub.publish(card.roomId, { type: "card", action: "updated", card });
    if (parsed.data.status) {
      await pushCardToJira({ store, secretBox, cardId: card.id, fetchImpl, allowEnvFallback: !hosted }).catch(() => undefined);
    }
    return c.json(card);
  });

  app.post("/api/cards/:cardId/jira-comment", async (c) => {
    const card = await requireCard(store, c.get("tenant").organization.id, c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    const parsed = jiraPushCommentSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    await pushCardToJira({ store, secretBox, cardId: card.id, comment: parsed.data.body, fetchImpl, allowEnvFallback: !hosted });
    return c.json({ ok: true });
  });

  app.get("/api/cards/:cardId/approval", async (c) => {
    const card = await requireCard(store, c.get("tenant").organization.id, c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    return c.json((await store.getPendingApproval(card.id)) ?? (await store.getLatestApproval(card.id)));
  });

  app.post("/api/cards/:cardId/approval/approve", async (c) => {
    const card = await requireCard(store, c.get("tenant").organization.id, c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    const project = await requireProject(store, c.get("tenant").organization.id, card.projectId);
    if (!project) return missing(c, "Project not found.");
    const parsed = approvalDecisionSchema.safeParse((await readJson(c)) ?? {});
    if (!parsed.success) return invalid(c, parsed.error);
    try {
      const result = await approvePushAndPullRequest({
        store,
        hub,
        worktrees,
        secretBox,
        policy,
        project,
        cardId: card.id,
        user: c.get("user"),
        fetchImpl,
        hosted,
        allowEnvFallback: !hosted,
        runners,
        organizationId: c.get("tenant").organization.id,
        manual: parsed.data.manual,
      });
      return c.json(result);
    } catch (error) {
      if (error instanceof StoreError) throw error;
      const message = error instanceof Error ? error.message : "Could not push the branch or open the pull request.";
      return c.json({ error: { code: "push_failed", message } }, 400);
    }
  });

  app.post("/api/cards/:cardId/approval/reject", async (c) => {
    const parsed = approvalDecisionSchema.safeParse((await readJson(c)) ?? {});
    if (!parsed.success) return invalid(c, parsed.error);
    const card = await requireCard(store, c.get("tenant").organization.id, c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    await rejectPush({ store, hub, cardId: card.id, user: c.get("user"), detail: parsed.data.detail });
    return c.json({ ok: true });
  });

  app.post("/api/cards/:cardId/sync-pr", async (c) => {
    const card = await requireCard(store, c.get("tenant").organization.id, c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    const project = await requireProject(store, c.get("tenant").organization.id, card.projectId);
    if (!project) return missing(c, "Project not found.");
    try {
      return c.json(await syncPullRequest({ store, hub, secretBox, project, cardId: card.id, fetchImpl, allowEnvFallback: !hosted }));
    } catch (error) {
      if (error instanceof StoreError) throw error;
      const message = error instanceof Error ? error.message : "Could not sync the pull request.";
      return c.json({ error: { code: "sync_failed", message } }, 400);
    }
  });

  app.get("/api/cards/:cardId/review", async (c) => {
    const card = await requireCard(store, c.get("tenant").organization.id, c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    const project = await requireProject(store, c.get("tenant").organization.id, card.projectId);
    if (!project) return missing(c, "Project not found.");
    return c.json(
      await buildReview({
        store,
        project,
        cardId: card.id,
        policy,
        worktrees,
        secretBox,
        fetchImpl,
        runners,
        organizationId: c.get("tenant").organization.id,
        userId: c.get("user").id,
        hosted,
        allowEnvFallback: !hosted,
      }),
    );
  });

  app.get("/api/cards/:cardId/comments", async (c) => {
    const card = await requireCard(store, c.get("tenant").organization.id, c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    return c.json(await store.listReviewComments(card.id));
  });

  app.post("/api/cards/:cardId/comments", async (c) => {
    const card = await requireCard(store, c.get("tenant").organization.id, c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    const parsed = createReviewCommentSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const user = c.get("user");
    const body = `${parsed.data.filePath}:${parsed.data.line}: ${parsed.data.body}`;
    const message = await store.addMessage({
      roomId: card.roomId,
      authorType: "human",
      authorId: user.id,
      authorName: user.displayName,
      body,
    });
    hub.publish(card.roomId, { type: "message", message });
    const comment = await store.addReviewComment({
      ...parsed.data,
      cardId: card.id,
      roomId: card.roomId,
      authorName: user.displayName,
      authorId: user.id,
      messageId: message.id,
    });
    return c.json({ comment, message }, 201);
  });

  app.get("/api/rooms", async (c) => {
    const projectId = c.req.query("projectId");
    if (!projectId) return c.json({ error: { code: "invalid", message: "projectId is required." } }, 400);
    if (!(await requireProject(store, c.get("tenant").organization.id, projectId))) return missing(c, "Project not found.");
    const kind = c.req.query("kind");
    if (kind === "dm") {
      return c.json({ error: { code: "invalid", message: "Use /api/dms for direct messages." } }, 400);
    }
    if (kind && kind !== "card" && kind !== "channel") {
      return c.json({ error: { code: "invalid", message: "Unknown room kind." } }, 400);
    }
    return c.json(
      await presentRooms(store, await store.listRooms(projectId, kind as RoomKind | undefined), c.get("user").id, hosted),
    );
  });

  app.get("/api/dms", async (c) => {
    const rooms = await store.listDirectMessages(c.get("tenant").organization.id, c.get("user").id);
    return c.json(await presentRooms(store, rooms, c.get("user").id, hosted));
  });

  app.get("/api/dms/candidates", async (c) => {
    return c.json(await store.listDmCandidates(c.get("tenant").organization.id, c.get("user").id));
  });

  app.post("/api/dms", async (c) => {
    const parsed = createDmSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const room = await store.openDirectMessage(c.get("tenant").organization.id, c.get("user").id, parsed.data);
    return c.json(await presentRoom(store, room, c.get("user").id, hosted), 201);
  });

  app.post("/api/rooms", async (c) => {
    const parsed = createRoomSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const project = await requireProject(store, c.get("tenant").organization.id, parsed.data.projectId);
    if (!project) return missing(c, "Project not found.");
    if (parsed.data.workingDir) {
      const checked = await validateUserFolder({
        runners,
        hosted,
        organizationId: c.get("tenant").organization.id,
        userId: c.get("user").id,
        folder: parsed.data.workingDir,
        requireGit: false,
      });
      if (!checked.ok) return c.json({ error: { code: "invalid", message: checked.message } }, 400);
    }
    const room = await store.createRoom(hosted ? { ...parsed.data, workingDir: null } : parsed.data);
    if (parsed.data.workingDir) await store.setUserRoomPath(c.get("user").id, room.id, parsed.data.workingDir);
    return c.json(await presentRoom(store, (await store.getRoom(room.id)) ?? room, c.get("user").id, hosted), 201);
  });

  app.get("/api/rooms/:roomId", async (c) => {
    const room = await requireRoom(store, c.get("tenant").organization.id, c.req.param("roomId"), c.get("user").id);
    if (!room) return missing(c, "Room not found.");
    const presented = room.kind === "dm" ? await store.presentDm(room, c.get("user").id) : room;
    return c.json(await presentRoom(store, presented, c.get("user").id, hosted));
  });

  app.patch("/api/rooms/:roomId", async (c) => {
    const parsed = updateRoomSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const room = await requireRoom(store, c.get("tenant").organization.id, c.req.param("roomId"), c.get("user").id);
    if (!room) return missing(c, "Room not found.");
    if (room.kind === "dm" && parsed.data.title) {
      return c.json({ error: { code: "invalid", message: "Direct messages keep the other participant's name." } }, 400);
    }
    if (parsed.data.workingDir) {
      const checked = await validateUserFolder({
        runners,
        hosted,
        organizationId: c.get("tenant").organization.id,
        userId: c.get("user").id,
        folder: parsed.data.workingDir,
        requireGit: false,
      });
      if (!checked.ok) return c.json({ error: { code: "invalid", message: checked.message } }, 400);
    }
    if (parsed.data.workingDir !== undefined) {
      await store.setUserRoomPath(c.get("user").id, room.id, parsed.data.workingDir);
    }
    const updated = await store.updateRoom(room.id, hosted ? { ...parsed.data, workingDir: undefined } : parsed.data);
    const presented = updated.kind === "dm" ? await store.presentDm(updated, c.get("user").id) : updated;
    return c.json(await presentRoom(store, presented, c.get("user").id, hosted));
  });

  app.delete("/api/rooms/:roomId", async (c) => {
    const room = await requireRoom(store, c.get("tenant").organization.id, c.req.param("roomId"), c.get("user").id);
    if (!room) return missing(c, "Room not found.");
    await store.deleteRoom(room.id);
    return c.json({ ok: true });
  });

  app.post("/api/rooms/:roomId/promote", async (c) => {
    const parsed = promoteRoomSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const room = await requireRoom(store, c.get("tenant").organization.id, c.req.param("roomId"), c.get("user").id);
    if (!room) return missing(c, "Room not found.");
    const result = await store.promoteRoom(room.id, parsed.data);
    return c.json(result, 201);
  });

  app.get("/api/rooms/:roomId/messages", async (c) => {
    const room = await requireRoom(store, c.get("tenant").organization.id, c.req.param("roomId"), c.get("user").id);
    if (!room) return missing(c, "Room not found.");
    return c.json(await store.listRootMessages(room.id, c.get("user").id));
  });

  app.post("/api/rooms/:roomId/messages", async (c) => {
    const room = await requireRoom(store, c.get("tenant").organization.id, c.req.param("roomId"), c.get("user").id);
    if (!room) return missing(c, "Room not found.");
    const parsed = createMessageSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const organizationId = c.get("tenant").organization.id;
    const agents = await store.listAgents(organizationId);
    const body = parsed.data.body.trim();
    const mentions = mentionRecords(body, agents);
    const user = c.get("user");
    let parentMessageId: string | null = null;
    if (parsed.data.parentMessageId) {
      parentMessageId = await store.resolveThreadParent(room.id, parsed.data.parentMessageId);
    }
    const message = await store.addMessage({
      roomId: room.id,
      authorType: "human",
      authorId: user.id,
      authorName: user.displayName,
      body,
      mentions,
      parentMessageId,
    });
    if (parsed.data.attachmentIds?.length) {
      await store.attachFilesToMessage(message.id, room.id, organizationId, parsed.data.attachmentIds);
    }
    const hydrated = (await store.getMessage(message.id, user.id)) ?? message;
    hub.publish(room.id, { type: "message", message: hydrated });
    const targets = await resolveMessageTargets(store, room, body, organizationId);
    if (targets.length > 0) {
      await startAgentRuns({
        store,
        hub,
        registry,
        policy,
        room,
        prompt: body,
        targets,
        sync: syncAgents,
        streamDelayMs,
        memory,
        worktrees,
        materializeWorktrees,
        decryptEnv: async (agentId) => decryptAgentEnv(store, secretBox, agentId),
        runners,
        organizationId,
        userId: user.id,
        hosted,
        parentMessageId,
        triggerMessageId: message.id,
        queue: runQueue,
        progress: runProgress,
      });
    }
    return c.json(hydrated, 201);
  });

  app.get("/api/messages/:messageId/thread", async (c) => {
    const organizationId = c.get("tenant").organization.id;
    const message = await store.getMessage(c.req.param("messageId"), c.get("user").id);
    if (!message) return missing(c, "Message not found.");
    const room = await requireRoom(store, organizationId, message.roomId, c.get("user").id);
    if (!room) return missing(c, "Message not found.");
    const parentId = message.parentMessageId ?? message.id;
    const parent = await store.getMessage(parentId, c.get("user").id);
    if (!parent) return missing(c, "Message not found.");
    return c.json({ parent, replies: await store.listThreadReplies(parentId, c.get("user").id) });
  });

  app.post("/api/messages/:messageId/reactions", async (c) => {
    const organizationId = c.get("tenant").organization.id;
    const message = await store.getMessage(c.req.param("messageId"));
    if (!message) return missing(c, "Message not found.");
    const room = await requireRoom(store, organizationId, message.roomId, c.get("user").id);
    if (!room) return missing(c, "Message not found.");
    const parsed = toggleReactionSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const reactions = await store.toggleReaction(message.id, c.get("user").id, parsed.data.emoji);
    hub.publish(room.id, { type: "reaction", messageId: message.id, reactions });
    return c.json({ messageId: message.id, reactions });
  });

  app.post("/api/messages/:messageId/save", async (c) => {
    const organizationId = c.get("tenant").organization.id;
    const message = await store.getMessage(c.req.param("messageId"));
    if (!message) return missing(c, "Message not found.");
    const room = await requireRoom(store, organizationId, message.roomId, c.get("user").id);
    if (!room) return missing(c, "Message not found.");
    const saved = await store.saveMessage({
      userId: c.get("user").id,
      organizationId,
      messageId: message.id,
    });
    return c.json(saved, 201);
  });

  app.delete("/api/messages/:messageId/save", async (c) => {
    const organizationId = c.get("tenant").organization.id;
    const message = await store.getMessage(c.req.param("messageId"));
    if (!message) return missing(c, "Message not found.");
    const room = await requireRoom(store, organizationId, message.roomId, c.get("user").id);
    if (!room) return missing(c, "Message not found.");
    await store.unsaveMessage(c.get("user").id, message.id);
    return c.json({ ok: true });
  });

  app.get("/api/saved-messages", async (c) => {
    return c.json(await store.listSavedMessages(c.get("user").id, c.get("tenant").organization.id));
  });

  app.get("/api/agent-runs/active", async (c) => {
    const runs = await store.listActiveRuns(c.get("tenant").organization.id, c.get("user").id);
    return c.json(runs.map((run) => ({ ...run, progress: runProgress.get(run.id) })));
  });

  app.get("/api/rooms/:roomId/agent-runs", async (c) => {
    const room = await requireRoom(store, c.get("tenant").organization.id, c.req.param("roomId"), c.get("user").id);
    if (!room) return missing(c, "Room not found.");
    const runs = await store.listRoomActiveRuns(room.id);
    return c.json(runs.map((run) => ({ ...run, progress: runProgress.get(run.id) })));
  });

  app.post("/api/uploads", async (c) => {
    const organizationId = c.get("tenant").organization.id;
    const body = await c.req.parseBody();
    const roomId = typeof body.roomId === "string" ? body.roomId : "";
    const room = await requireRoom(store, organizationId, roomId, c.get("user").id);
    if (!room) return missing(c, "Room not found.");
    const file = body.file;
    if (!file || typeof file === "string") {
      return c.json({ error: { code: "invalid", message: "A file is required." } }, 400);
    }
    const declaredSize = Number(c.req.header("content-length") ?? "0");
    if (Number.isFinite(declaredSize) && declaredSize > MAX_UPLOAD_BYTES + 1024 * 1024) {
      return c.json({ error: { code: "invalid", message: "Files must be 50MB or smaller." } }, 400);
    }
    try {
      const bytes = Buffer.from(await file.arrayBuffer());
      const stored = await storeUpload({
        dataDir,
        filename: file.name || "upload",
        mimeType: file.type || "application/octet-stream",
        bytes,
      });
      const attachment = await store.createAttachment({
        id: stored.id,
        organizationId,
        roomId: room.id,
        filename: stored.filename,
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
        storagePath: stored.storagePath,
      });
      return c.json(attachment, 201);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not store the upload.";
      return c.json({ error: { code: "invalid", message } }, 400);
    }
  });

  app.get("/api/uploads/:attachmentId", async (c) => {
    const organizationId = c.get("tenant").organization.id;
    const attachment = await store.getAttachment(c.req.param("attachmentId"));
    if (!attachment || attachment.organizationId !== organizationId) return missing(c, "Attachment not found.");
    const room = await requireRoom(store, organizationId, attachment.roomId, c.get("user").id);
    if (!room) return missing(c, "Attachment not found.");
    return fileResponse({
      storagePath: attachment.storagePath,
      mimeType: attachment.mimeType,
      filename: attachment.filename,
      rangeHeader: c.req.header("range"),
    });
  });

  app.get("/runner/install.sh", (c) => {
    const source = readRunnerInstallFile(repoRoot, "install.sh");
    if (!source) return c.json({ error: { code: "not_found", message: "Runner installer is not available." } }, 404);
    const origin =
      hosted && hostedRuntime.publicUrl
        ? hostedRuntime.publicUrl
        : requestOrigin(c.req.url, {
            proto: hostedRuntime.trustProxy ? c.req.header("x-forwarded-proto") : undefined,
            host: c.req.header("host"),
            forwardedHost: hostedRuntime.trustProxy ? c.req.header("x-forwarded-host") : undefined,
          });
    return c.body(renderInstallScript(source, origin), 200, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-cache",
    });
  });

  app.get("/runner/uninstall.sh", (c) => {
    const source = readRunnerInstallFile(repoRoot, "uninstall.sh");
    if (!source) return c.json({ error: { code: "not_found", message: "Runner uninstaller is not available." } }, 404);
    return c.body(source, 200, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-cache",
    });
  });

  app.get("/runner/manifest.json", (c) => {
    const manifest = runnerBundleManifest(repoRoot);
    if (!manifest) {
      return c.json(
        { error: { code: "unavailable", message: "Runner bundle is not available. Rebuild the control plane." } },
        503,
      );
    }
    return c.json(manifest, 200, { "cache-control": "no-cache" });
  });

  app.get("/runner/bundle.tgz", (c) => {
    const archive = ensureRunnerBundle(repoRoot);
    if (!archive) {
      return c.json(
        { error: { code: "unavailable", message: "Runner bundle is not available. Rebuild the control plane." } },
        503,
      );
    }
    const body = readFileSync(archive);
    return c.body(body, 200, {
      "content-type": "application/gzip",
      "cache-control": "no-cache",
    });
  });

  app.notFound(async (c) => {
    if (c.req.path.startsWith("/api") || c.req.path.startsWith("/runner") || !webRoot) {
      return c.json({ error: { code: "not_found", message: "Not found" } }, 404);
    }
    const file = resolveWebFile(webRoot, c.req.path);
    if (!file) return c.json({ error: { code: "not_found", message: "Not found" } }, 404);
    const asset = await readWebFile(file);
    return c.body(new Uint8Array(asset.body), 200, { "content-type": asset.type });
  });

  return {
    app,
    store,
    hub,
    policy,
    memory,
    worktrees,
    runners,
    seed: () => seedIfEmpty(store, repoRoot, hosted),
    attachWebSocket: (server) => attachWebSocket(server, hub, store, authMode, runners, hostedRuntime, wsPingIntervalMs),
    startBackgroundSync: () => startBackgroundSync(store, secretBox, fetchImpl, !hosted),
    close: () => {
      runners.close();
      void handle.close();
    },
  };
}

export async function createConfiguredApp(options: AppOptions = {}): Promise<ViocodeApp> {
  const handle =
    options.handle ??
    (await openConfiguredDatabase({
      databaseFile: options.databaseFile,
      databaseUrl: options.databaseUrl,
    }));
  const created = createApp({ ...options, handle });
  await created.store.failInterruptedRuns();
  return created;
}

async function requireProject(store: Store, organizationId: string, projectId: string) {
  const project = await store.getProject(projectId);
  if (!project || project.organizationId !== organizationId) return null;
  return project;
}

async function requireCard(store: Store, organizationId: string, cardId: string) {
  const card = await store.getCard(cardId);
  if (!card) return null;
  const project = await requireProject(store, organizationId, card.projectId);
  return project ? card : null;
}

async function requireRoom(store: Store, organizationId: string, roomId: string, userId: string) {
  const room = await store.getRoom(roomId);
  if (!room) return null;
  if (!(await store.userCanAccessRoom(room, userId, organizationId))) return null;
  return room;
}

async function resolveMessageTargets(store: Store, room: Awaited<ReturnType<Store["getRoom"]>> extends infer T ? Exclude<T, null> : never, body: string, organizationId: string) {
  if (room.kind === "dm") {
    if (room.dmPeerKind !== "agent" || !room.dmPeerId) return [];
    const agent = await store.getAgent(room.dmPeerId);
    if (!agent || agent.organizationId !== organizationId) return [];
    return [{ adapterId: agent.provider, agent, handle: agent.handle }];
  }
  return resolveRunTargets(store, body, organizationId);
}

async function requireAgent(store: Store, organizationId: string, agentId: string) {
  const agent = await store.getAgent(agentId);
  if (!agent || agent.organizationId !== organizationId) return null;
  return agent;
}

async function providerSecret(
  store: Store,
  secretBox: SecretBox,
  kind: string,
  organizationId?: string,
): Promise<{ apiKey: string | null; baseUrl: string | null; model: string | null }> {
  const provider = await store.getProviderByKind(kind, organizationId);
  if (!provider?.encryptedSecret) return { apiKey: null, baseUrl: provider?.baseUrl ?? null, model: provider?.model ?? null };
  return {
    apiKey: decryptSecret(provider.encryptedSecret, secretBox.key),
    baseUrl: provider.baseUrl,
    model: provider.model,
  };
}

async function publicAgent(
  store: Store,
  secretBox: SecretBox,
  agent: Awaited<ReturnType<Store["getAgent"]>> extends infer T ? Exclude<T, null> : never,
  includeSecrets = false,
) {
  const rows = includeSecrets ? await store.listEnvVars(agent.id) : [];
  return {
    ...agent,
    envVars: rows.map((row) => ({
      id: row.id,
      agentId: row.agentId,
      key: row.key,
      valuePreview: maskSecret(decryptSecret(row.encryptedValue, secretBox.key)),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
  };
}

function requireOrgAdmin(
  c: {
    get: (key: "tenant") => TenantContext;
    json: (body: unknown, status?: 403) => Response;
  },
  message: string,
): Response | null {
  if (isOrgAdmin(c.get("tenant").role)) return null;
  return c.json({ error: { code: "forbidden", message } }, 403);
}

async function decryptAgentEnv(store: Store, secretBox: SecretBox, agentId: string): Promise<Record<string, string>> {
  const rows = await store.listEnvVars(agentId);
  const env: Record<string, string> = {};
  for (const row of rows) env[row.key] = decryptSecret(row.encryptedValue, secretBox.key);
  return env;
}

function createEmbeddingProvider(): EmbeddingProvider {
  const provider = process.env.VIOCODE_EMBEDDING_PROVIDER ?? "hash";
  if (provider === "openai" && process.env.OPENAI_API_KEY) {
    return new OpenAiEmbeddingProvider(process.env.OPENAI_API_KEY, process.env.VIOCODE_EMBEDDING_MODEL ?? "text-embedding-3-small");
  }
  if (provider === "ollama") {
    return new OllamaEmbeddingProvider(process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434", process.env.VIOCODE_EMBEDDING_MODEL ?? "nomic-embed-text");
  }
  return new HashEmbeddingProvider();
}

function attachWebSocket(
  server: Server,
  hub: RoomHub,
  store: Store,
  authMode: AuthMode,
  runners: RunnerRegistry,
  hostedRuntime: HostedRuntime,
  wsPingIntervalMs: number,
): WebSocketServer {
  const rooms = new WebSocketServer({ noServer: true });
  const runnerWss = new WebSocketServer({ noServer: true });

  rooms.on("connection", (socket, request) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const roomId = url.searchParams.get("roomId");
    if (!roomId) {
      socket.close(1008, "roomId is required");
      return;
    }
    void resolveSocketUser(store, authMode, request).then(async (user) => {
      if (!user) {
        socket.close(1008, "Sign in required");
        return;
      }
      const room = await store.getRoom(roomId);
      const organizationId = room ? await store.roomOrganizationId(room) : null;
      const allowed = Boolean(room && organizationId && (await store.userCanAccessRoom(room, user.id, organizationId)));
      if (!allowed || !organizationId) {
        socket.close(1008, "Room not found");
        return;
      }
      hub.trackSocket(socket, user.id, organizationId);
      hub.keepAlive(socket, wsPingIntervalMs);
      socket.send(JSON.stringify({ type: "ready", roomId }));
      const unsubscribe = hub.subscribe(roomId, (payload) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload));
      });
      socket.on("close", unsubscribe);
    });
  });

  runnerWss.on("connection", (socket, request) => {
    const pending: string[] = [];
    const buffer = (data: WebSocket.RawData) => {
      pending.push(String(data));
    };
    socket.on("message", buffer);
    const url = new URL(request.url ?? "/", "http://localhost");
    void resolveRunnerAuth({
      store,
      authMode,
      authorization: request.headers.authorization,
      queryToken: url.searchParams.get("token"),
    }).then((auth) => {
      socket.off("message", buffer);
      if (!auth) {
        socket.close(1008, RUNNER_TOKEN_REJECTED);
        return;
      }
      runners.attach(socket, auth.user.id, auth.organizationId);
      for (const raw of pending) socket.emit("message", raw);
    });
  });

  server.on("upgrade", (request, socket, head) => {
    const origin = typeof request.headers.origin === "string" ? request.headers.origin : undefined;
    const hostHeader = typeof request.headers.host === "string" ? request.headers.host : undefined;
    if (
      origin &&
      !originAllowed({
        origin,
        hosted: hostedRuntime.hosted,
        publicUrl: hostedRuntime.publicUrl,
        hostHeader,
      })
    ) {
      socket.destroy();
      return;
    }
    if (hostedRuntime.hosted && !origin) {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (url.pathname === "/ws") {
        socket.destroy();
        return;
      }
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname === "/ws") {
      rooms.handleUpgrade(request, socket, head, (ws) => {
        rooms.emit("connection", ws, request);
      });
      return;
    }
    if (url.pathname === "/ws/runner") {
      runnerWss.handleUpgrade(request, socket, head, (ws) => {
        runnerWss.emit("connection", ws, request);
      });
      return;
    }
    socket.destroy();
  });

  return rooms;
}

function resolveSocketUser(
  store: Store,
  authMode: AuthMode,
  request: { url?: string; headers: { cookie?: string; authorization?: string } },
) {
  const url = new URL(request.url ?? "/", "http://localhost");
  return resolveRequestUser({
    store,
    authMode,
    cookieHeader: request.headers.cookie,
    authorization:
      request.headers.authorization ?? (url.searchParams.get("token") ? `Bearer ${url.searchParams.get("token")}` : undefined),
  });
}

async function validateUserFolder(options: {
  runners: RunnerRegistry;
  hosted: boolean;
  organizationId: string;
  userId: string;
  folder: string;
  requireGit: boolean;
}): Promise<{ ok: true; resolvedPath: string | null; viaRunner: boolean } | { ok: false; message: string }> {
  const folder = options.folder.trim();
  if (!folder) return { ok: false, message: "Enter a folder path on your computer." };
  const userId = options.hosted ? options.userId : undefined;
  const online = options.runners.findOnline(options.organizationId, userId);
  if (online) {
    try {
      const inspected = await options.runners.inspect({
        organizationId: options.organizationId,
        userId,
        path: folder,
      });
      if (!inspected) return { ok: false, message: "Connect a runner on your computer to validate this folder." };
      const inspection = inspected.inspection;
      if (!inspected.ok || !inspection?.allowed || !inspection.exists || !inspection.isDirectory) {
        return {
          ok: false,
          message: inspection?.message ?? inspected.message ?? "The connected runner cannot use that folder.",
        };
      }
      if (options.requireGit && inspection.isGitRepo === false && online.protocolVersion >= 2) {
        return { ok: false, message: "That folder is not a git repository on your computer." };
      }
      return { ok: true, resolvedPath: inspection.resolvedPath, viaRunner: true };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "Could not validate that folder." };
    }
  }
  if (options.hosted) {
    return {
      ok: false,
      message: "Hosted mode does not read the server filesystem. Connect your runner and set a folder on your computer.",
    };
  }
  if (options.requireGit) {
    try {
      const resolved = await attachLocalRepo(folder);
      return { ok: true, resolvedPath: resolved, viaRunner: false };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "Could not attach the repository." };
    }
  }
  return { ok: true, resolvedPath: folder, viaRunner: false };
}

function loadPolicy(repoRoot: string): GuardrailPolicy {
  const primary = path.join(repoRoot, "guardrails.yaml");
  const fallback = path.join(repoRoot, "guardrails.example.yaml");
  const file = existsSync(primary) ? primary : fallback;
  return loadGuardrailFile(file);
}

function defaultWebRoot(repoRoot: string): string | null {
  const candidate = path.join(repoRoot, "apps", "web", "dist");
  return existsSync(path.join(candidate, "index.html")) ? candidate : null;
}

async function lookupLogin(store: Store, emailOrHandle: string) {
  const value = emailOrHandle.trim();
  if (value.includes("@")) return store.getUserByEmail(value);
  const user = await store.getUserByHandle(value);
  if (!user) return store.getUserByEmail(`${value}@viocode.local`);
  return store.getUserByEmail(user.email);
}

function cookieToken(header: string | undefined): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === "viocode_session") return decodeURIComponent(rest.join("="));
  }
  return null;
}

function startBackgroundSync(store: Store, secretBox: SecretBox, fetchImpl: typeof fetch, allowEnvFallback: boolean): () => void {
  const timer = setInterval(() => {
    void store.listEnabledJiraConfigs().then(async (configs) => {
      for (const config of configs) {
        if (!config.syncIntervalSeconds) continue;
        const last = config.lastSyncedAt ? new Date(config.lastSyncedAt).getTime() : 0;
        if (Date.now() - last < config.syncIntervalSeconds * 1000) continue;
        await syncProjectTracker({ store, secretBox, projectId: config.projectId, fetchImpl, allowEnvFallback }).catch(() => undefined);
      }
    });
  }, 15_000);
  timer.unref?.();
  return () => clearInterval(timer);
}

function parseTier(value: string | undefined): MemoryTier | undefined {
  if (value === "consciousness" || value === "memory" || value === "collective") return value;
  return undefined;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

function invalid(c: { json: (body: unknown, status?: 400) => Response }, error: ZodError) {
  return c.json(
    { error: { code: "invalid", message: error.issues[0]?.message ?? "Invalid request", issues: error.issues } },
    400,
  );
}

function missing(c: { json: (body: unknown, status?: 404) => Response }, message: string) {
  return c.json({ error: { code: "not_found", message } }, 404);
}

function cookieSecure(
  c: { req: { header: (name: string) => string | undefined } },
  hostedRuntime: HostedRuntime,
): boolean {
  return requestIsHttps({
    publicUrl: hostedRuntime.publicUrl,
    forwardedProto: c.req.header("x-forwarded-proto"),
    trustProxy: hostedRuntime.trustProxy,
  });
}

function limitAuth(
  c: {
    req: { header: (name: string) => string | undefined };
    json: (body: unknown, status?: 429) => Response;
    header: (name: string, value: string) => void;
  },
  limiter: { hit: (key: string) => { ok: boolean; retryAfterSeconds: number } },
  hostedRuntime: HostedRuntime,
  action: string,
): Response | null {
  if (!hostedRuntime.hosted) return null;
  const ip = clientIp({
    forwardedFor: c.req.header("x-forwarded-for"),
    realIp: c.req.header("x-real-ip"),
    trustProxy: hostedRuntime.trustProxy,
  });
  const result = limiter.hit(`${action}:${ip}`);
  if (result.ok) return null;
  c.header("Retry-After", String(result.retryAfterSeconds));
  return c.json({ error: { code: "rate_limited", message: "Too many attempts. Try again later." } }, 429);
}
