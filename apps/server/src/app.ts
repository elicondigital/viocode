import { existsSync } from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import { WebSocketServer } from "ws";
import { Hono } from "hono";
import { openConfiguredDatabase, openSqliteHandle, type DatabaseHandle } from "@viocode/db";
import {
  CLI_AGENT_SPECS,
  JiraIssueTracker,
  attachRepoSchema,
  createAgentSchema,
  createCardSchema,
  createMemorySchema,
  createMessageSchema,
  createProjectSchema,
  createReviewCommentSchema,
  createRoomSchema,
  loadGuardrailFile,
  promoteRoomSchema,
  searchMemorySchema,
  updateAgentSchema,
  updateCardSchema,
  updateProjectSchema,
  updateSettingsSchema,
  upsertEnvVarSchema,
  upsertProviderSchema,
  type GuardrailPolicy,
  type RoomKind,
} from "@viocode/core";
import { ZodError } from "zod";
import { commandOnPath } from "./agents/cli.js";
import { describeRegistry, createRegistry, type AgentRegistry } from "./agents/registry.js";
import { decryptSecret, encryptSecret, loadSecretBox, maskSecret, type SecretBox } from "./crypto.js";
import { HashEmbeddingProvider, OllamaEmbeddingProvider, OpenAiEmbeddingProvider, type EmbeddingProvider } from "./embeddings.js";
import { RoomHub } from "./hub.js";
import { NativeIssueTracker } from "./issues.js";
import { MemoryStore } from "./memory.js";
import { mentionRecords, resolveRunTargets } from "./mentions-resolve.js";
import { QdrantClient } from "./qdrant.js";
import { buildReview } from "./review.js";
import { localUser, startAgentRuns } from "./runner.js";
import { seedIfEmpty } from "./seed.js";
import { Store, StoreError } from "./store.js";
import { readWebFile, resolveWebFile } from "./static.js";
import { attachLocalRepo, WorktreeManager } from "./worktree-manager.js";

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
}

export interface ViocodeApp {
  app: Hono;
  store: Store;
  hub: RoomHub;
  policy: GuardrailPolicy;
  memory: MemoryStore;
  worktrees: WorktreeManager;
  seed: () => Promise<void>;
  attachWebSocket: (server: Server) => WebSocketServer;
  close: () => void;
}

export function createApp(options: AppOptions = {}): ViocodeApp {
  const repoRoot = options.repoRoot ?? process.cwd();
  const handle = options.handle ?? openSqliteHandle(options.databaseFile ?? ":memory:");
  const store = new Store(handle);
  const hub = new RoomHub();
  const policy = loadPolicy(repoRoot);
  const secretBox = options.secretBox ?? loadSecretBox();
  const worktrees = new WorktreeManager();
  const embeddings = createEmbeddingProvider();
  const qdrant = options.qdrantUrl ? new QdrantClient(options.qdrantUrl) : null;
  const memory = new MemoryStore(store, embeddings, qdrant);
  const registry =
    options.registry ??
    createRegistry({
      anthropic: () => providerSecret(store, secretBox, "api-anthropic"),
      openai: async () => {
        const openai = await providerSecret(store, secretBox, "api-openai");
        if (openai.apiKey) return openai;
        return providerSecret(store, secretBox, "api-openrouter");
      },
      openrouter: () => providerSecret(store, secretBox, "api-openrouter"),
    });
  const syncAgents = options.syncAgents ?? false;
  const streamDelayMs = options.streamDelayMs ?? (syncAgents ? 0 : 36);
  const webRoot = options.webRoot === undefined ? defaultWebRoot(repoRoot) : options.webRoot;
  const materializeWorktrees = options.materializeWorktrees ?? false;

  const app = new Hono();

  app.onError((error, c) => {
    if (error instanceof StoreError) {
      const body = { error: { code: error.code, message: error.message } };
      if (error.status === 409) return c.json(body, 409);
      if (error.status === 404) return c.json(body, 404);
      return c.json(body, 400);
    }
    console.error(error);
    return c.json({ error: { code: "internal", message: "Internal error" } }, 500);
  });

  app.get("/api/health", (c) =>
    c.json({
      ok: true,
      service: "viocode",
      version: "0.2.0",
      dialect: handle.dialect,
      qdrant: Boolean(options.qdrantUrl),
    }),
  );

  app.get("/api/agents", async (c) => c.json(await describeRegistry(registry)));

  app.get("/api/settings", async (c) => {
    const settings = await store.getSettings();
    return c.json({ ...settings, secretWarning: secretBox.warning });
  });

  app.patch("/api/settings", async (c) => {
    const parsed = updateSettingsSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const settings = await store.updateSettings(parsed.data);
    return c.json({ ...settings, secretWarning: secretBox.warning });
  });

  app.get("/api/providers", async (c) => {
    const rows = await store.listProviders();
    return c.json(
      rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        label: row.label,
        enabled: row.enabled,
        baseUrl: row.baseUrl,
        model: row.model,
        hasSecret: row.hasSecret,
        secretPreview: row.encryptedSecret ? maskSecret(decryptSecret(row.encryptedSecret, secretBox.key)) : null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })),
    );
  });

  app.put("/api/providers", async (c) => {
    const parsed = upsertProviderSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const encryptedSecret =
      parsed.data.secret === undefined
        ? undefined
        : parsed.data.secret
          ? encryptSecret(parsed.data.secret, secretBox.key)
          : null;
    const saved = await store.upsertProvider({
      ...parsed.data,
      encryptedSecret,
      secretPreview: parsed.data.secret ? maskSecret(parsed.data.secret) : parsed.data.secret === null ? null : undefined,
    });
    return c.json(saved);
  });

  app.get("/api/providers/detect", async (c) => {
    const detected = [];
    for (const spec of CLI_AGENT_SPECS) {
      detected.push({
        id: spec.id,
        label: spec.label,
        command: spec.command,
        available: await commandOnPath(spec.command),
      });
    }
    return c.json(detected);
  });

  app.get("/api/agent-profiles", async (c) => c.json(await Promise.all((await store.listAgents()).map((agent) => publicAgent(store, secretBox, agent)))));

  app.post("/api/agent-profiles", async (c) => {
    const parsed = createAgentSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    return c.json(await publicAgent(store, secretBox, await store.createAgent(parsed.data)), 201);
  });

  app.get("/api/agent-profiles/:agentId", async (c) => {
    const agent = await store.getAgent(c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    return c.json(await publicAgent(store, secretBox, agent));
  });

  app.patch("/api/agent-profiles/:agentId", async (c) => {
    const parsed = updateAgentSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    return c.json(await publicAgent(store, secretBox, await store.updateAgent(c.req.param("agentId"), parsed.data)));
  });

  app.delete("/api/agent-profiles/:agentId", async (c) => {
    await store.deleteAgent(c.req.param("agentId"));
    return c.json({ ok: true });
  });

  app.put("/api/agent-profiles/:agentId/env", async (c) => {
    const parsed = upsertEnvVarSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const saved = await store.upsertEnvVar(
      c.req.param("agentId"),
      parsed.data.key,
      encryptSecret(parsed.data.value, secretBox.key),
      maskSecret(parsed.data.value),
    );
    return c.json(saved);
  });

  app.delete("/api/agent-profiles/:agentId/env/:key", async (c) => {
    await store.deleteEnvVar(c.req.param("agentId"), c.req.param("key"));
    return c.json({ ok: true });
  });

  app.get("/api/agent-profiles/:agentId/memories", async (c) => {
    const agent = await store.getAgent(c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    return c.json(await memory.list({ agentId: agent.id }));
  });

  app.post("/api/agent-profiles/:agentId/memories", async (c) => {
    const agent = await store.getAgent(c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    const parsed = createMemorySchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    return c.json(await memory.add({ ...parsed.data, agentId: agent.id }), 201);
  });

  app.post("/api/agent-profiles/:agentId/memories/search", async (c) => {
    const agent = await store.getAgent(c.req.param("agentId"));
    if (!agent) return missing(c, "Agent not found.");
    const parsed = searchMemorySchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    return c.json(await memory.search(parsed.data.query, { agentId: agent.id, projectId: parsed.data.projectId }, parsed.data.limit ?? 8));
  });

  app.delete("/api/memories/:memoryId", async (c) => {
    await memory.remove(c.req.param("memoryId"));
    return c.json({ ok: true });
  });

  app.get("/api/projects", async (c) => c.json(await store.listProjects()));

  app.post("/api/projects", async (c) => {
    const parsed = createProjectSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const project = await store.createProject(parsed.data);
    return c.json(project, 201);
  });

  app.get("/api/projects/:projectId", async (c) => {
    const project = await store.getProject(c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    return c.json(project);
  });

  app.patch("/api/projects/:projectId", async (c) => {
    const parsed = updateProjectSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    return c.json(await store.updateProject(c.req.param("projectId"), parsed.data));
  });

  app.post("/api/projects/:projectId/attach-repo", async (c) => {
    const project = await store.getProject(c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const parsed = attachRepoSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    try {
      const repoRootPath = await attachLocalRepo(parsed.data.repoPath);
      return c.json(await store.updateProject(project.id, { repoRoot: repoRootPath }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not attach the repository.";
      return c.json({ error: { code: "invalid", message } }, 400);
    }
  });

  app.get("/api/projects/:projectId/board", async (c) => c.json(await store.board(c.req.param("projectId"))));

  app.get("/api/projects/:projectId/issues", async (c) => {
    const project = await store.getProject(c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const tracker = new NativeIssueTracker(store, project.id);
    return c.json(await tracker.list());
  });

  app.post("/api/projects/:projectId/sync", async (c) => {
    const project = await store.getProject(c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    if (project.issueTracker !== "jira") {
      const tracker = new NativeIssueTracker(store, project.id);
      return c.json(await tracker.pull());
    }
    const config = jiraConfig();
    if (!config) {
      return c.json(
        { error: { code: "not_configured", message: "Jira environment variables are not set." } },
        409,
      );
    }
    const tracker = new JiraIssueTracker(config);
    return c.json(await tracker.pull());
  });

  app.post("/api/cards", async (c) => {
    const parsed = createCardSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const card = await store.createCard(parsed.data);
    return c.json(card, 201);
  });

  app.get("/api/cards/:cardId", async (c) => {
    const card = await store.getCard(c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    return c.json(card);
  });

  app.patch("/api/cards/:cardId", async (c) => {
    const parsed = updateCardSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const card = await store.updateCard(c.req.param("cardId"), parsed.data);
    return c.json(card);
  });

  app.get("/api/cards/:cardId/review", async (c) => {
    const card = await store.getCard(c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    const project = await store.getProject(card.projectId);
    if (!project) return missing(c, "Project not found.");
    return c.json(await buildReview({ store, project, cardId: card.id, policy, worktrees }));
  });

  app.get("/api/cards/:cardId/comments", async (c) => {
    const card = await store.getCard(c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    return c.json(await store.listReviewComments(card.id));
  });

  app.post("/api/cards/:cardId/comments", async (c) => {
    const card = await store.getCard(c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    const parsed = createReviewCommentSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const body = `${parsed.data.filePath}:${parsed.data.line}: ${parsed.data.body}`;
    const message = await store.addMessage({
      roomId: card.roomId,
      authorType: "human",
      authorId: localUser().id,
      authorName: localUser().name,
      body,
    });
    hub.publish(card.roomId, { type: "message", message });
    const comment = await store.addReviewComment({
      ...parsed.data,
      cardId: card.id,
      roomId: card.roomId,
      authorName: localUser().name,
      messageId: message.id,
    });
    return c.json({ comment, message }, 201);
  });

  app.get("/api/rooms", async (c) => {
    const projectId = c.req.query("projectId");
    if (!projectId) return c.json({ error: { code: "invalid", message: "projectId is required." } }, 400);
    if (!(await store.getProject(projectId))) return missing(c, "Project not found.");
    const kind = c.req.query("kind");
    if (kind && kind !== "card" && kind !== "channel" && kind !== "dm") {
      return c.json({ error: { code: "invalid", message: "Unknown room kind." } }, 400);
    }
    return c.json(await store.listRooms(projectId, kind as RoomKind | undefined));
  });

  app.post("/api/rooms", async (c) => {
    const parsed = createRoomSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const room = await store.createRoom(parsed.data);
    return c.json(room, 201);
  });

  app.get("/api/rooms/:roomId", async (c) => {
    const room = await store.getRoom(c.req.param("roomId"));
    if (!room) return missing(c, "Room not found.");
    return c.json(room);
  });

  app.post("/api/rooms/:roomId/promote", async (c) => {
    const parsed = promoteRoomSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const result = await store.promoteRoom(c.req.param("roomId"), parsed.data);
    return c.json(result, 201);
  });

  app.get("/api/rooms/:roomId/messages", async (c) => {
    const room = await store.getRoom(c.req.param("roomId"));
    if (!room) return missing(c, "Room not found.");
    return c.json(await store.listMessages(room.id));
  });

  app.post("/api/rooms/:roomId/messages", async (c) => {
    const room = await store.getRoom(c.req.param("roomId"));
    if (!room) return missing(c, "Room not found.");
    const parsed = createMessageSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const agents = await store.listAgents();
    const mentions = mentionRecords(parsed.data.body, agents);
    const message = await store.addMessage({
      roomId: room.id,
      authorType: "human",
      authorId: localUser().id,
      authorName: localUser().name,
      body: parsed.data.body,
      mentions,
    });
    hub.publish(room.id, { type: "message", message });
    const targets = await resolveRunTargets(store, parsed.data.body);
    if (targets.length > 0) {
      await startAgentRuns({
        store,
        hub,
        registry,
        policy,
        room,
        prompt: parsed.data.body,
        targets,
        sync: syncAgents,
        streamDelayMs,
        memory,
        worktrees,
        materializeWorktrees,
        decryptEnv: async (agentId) => decryptAgentEnv(store, secretBox, agentId),
      });
    }
    return c.json(message, 201);
  });

  app.notFound(async (c) => {
    if (c.req.path.startsWith("/api") || !webRoot) {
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
    seed: () => seedIfEmpty(store, repoRoot),
    attachWebSocket: (server) => attachWebSocket(server, hub),
    close: () => {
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
  return createApp({ ...options, handle });
}

async function providerSecret(
  store: Store,
  secretBox: SecretBox,
  kind: string,
): Promise<{ apiKey: string | null; baseUrl: string | null; model: string | null }> {
  const provider = await store.getProviderByKind(kind);
  if (!provider?.encryptedSecret) return { apiKey: null, baseUrl: provider?.baseUrl ?? null, model: provider?.model ?? null };
  return {
    apiKey: decryptSecret(provider.encryptedSecret, secretBox.key),
    baseUrl: provider.baseUrl,
    model: provider.model,
  };
}

async function publicAgent(store: Store, secretBox: SecretBox, agent: Awaited<ReturnType<Store["getAgent"]>> extends infer T ? Exclude<T, null> : never) {
  const rows = await store.listEnvVars(agent.id);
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

function attachWebSocket(server: Server, hub: RoomHub): WebSocketServer {
  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", (socket, request) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const roomId = url.searchParams.get("roomId");
    if (!roomId) {
      socket.close(1008, "roomId is required");
      return;
    }
    socket.send(JSON.stringify({ type: "ready", roomId }));
    const unsubscribe = hub.subscribe(roomId, (payload) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload));
    });
    socket.on("close", unsubscribe);
  });
  return wss;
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

function jiraConfig(): { baseUrl: string; email: string; apiToken: string; projectKey: string } | null {
  const baseUrl = process.env.JIRA_BASE_URL;
  const email = process.env.JIRA_EMAIL;
  const apiToken = process.env.JIRA_API_TOKEN;
  const projectKey = process.env.JIRA_PROJECT_KEY;
  if (!baseUrl || !email || !apiToken || !projectKey) return null;
  return { baseUrl, email, apiToken, projectKey };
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
