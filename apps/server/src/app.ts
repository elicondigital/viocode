import { existsSync } from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import { WebSocketServer } from "ws";
import { Hono } from "hono";
import { openDatabase } from "@viocode/db";
import {
  JiraIssueTracker,
  createMessageSchema,
  createCardSchema,
  createProjectSchema,
  createRoomSchema,
  loadGuardrailFile,
  parseMentions,
  promoteRoomSchema,
  routeAgentMentions,
  updateCardSchema,
  type GuardrailPolicy,
  type RoomKind,
} from "@viocode/core";
import { ZodError } from "zod";
import { describeRegistry, createRegistry, type AgentRegistry } from "./agents/registry.js";
import { RoomHub } from "./hub.js";
import { NativeIssueTracker } from "./issues.js";
import { buildReview } from "./review.js";
import { localUser, startAgentRuns } from "./runner.js";
import { seedIfEmpty } from "./seed.js";
import { Store, StoreError } from "./store.js";
import { readWebFile, resolveWebFile } from "./static.js";

export interface AppOptions {
  databaseFile?: string;
  repoRoot?: string;
  syncAgents?: boolean;
  streamDelayMs?: number;
  registry?: AgentRegistry;
  webRoot?: string | null;
}

export interface ViocodeApp {
  app: Hono;
  store: Store;
  hub: RoomHub;
  policy: GuardrailPolicy;
  seed: () => void;
  attachWebSocket: (server: Server) => WebSocketServer;
  close: () => void;
}

export function createApp(options: AppOptions = {}): ViocodeApp {
  const repoRoot = options.repoRoot ?? process.cwd();
  const opened = openDatabase(options.databaseFile ?? ":memory:");
  const store = new Store(opened.db);
  const hub = new RoomHub();
  const policy = loadPolicy(repoRoot);
  const registry = options.registry ?? createRegistry();
  const syncAgents = options.syncAgents ?? false;
  const streamDelayMs = options.streamDelayMs ?? (syncAgents ? 0 : 36);
  const webRoot = options.webRoot === undefined ? defaultWebRoot(repoRoot) : options.webRoot;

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

  app.get("/api/health", (c) => c.json({ ok: true, service: "viocode", version: "0.1.0" }));

  app.get("/api/agents", async (c) => c.json(await describeRegistry(registry)));

  app.get("/api/projects", (c) => c.json(store.listProjects()));

  app.post("/api/projects", async (c) => {
    const parsed = createProjectSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const project = store.createProject(parsed.data);
    return c.json(project, 201);
  });

  app.get("/api/projects/:projectId", (c) => {
    const project = store.getProject(c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    return c.json(project);
  });

  app.get("/api/projects/:projectId/board", (c) => c.json(store.board(c.req.param("projectId"))));

  app.get("/api/projects/:projectId/issues", async (c) => {
    const project = store.getProject(c.req.param("projectId"));
    if (!project) return missing(c, "Project not found.");
    const tracker = new NativeIssueTracker(store, project.id);
    return c.json(await tracker.list());
  });

  app.post("/api/projects/:projectId/sync", async (c) => {
    const project = store.getProject(c.req.param("projectId"));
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
    const card = store.createCard(parsed.data);
    return c.json(card, 201);
  });

  app.get("/api/cards/:cardId", (c) => {
    const card = store.getCard(c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    return c.json(card);
  });

  app.patch("/api/cards/:cardId", async (c) => {
    const parsed = updateCardSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const card = store.updateCard(c.req.param("cardId"), parsed.data);
    return c.json(card);
  });

  app.get("/api/cards/:cardId/review", async (c) => {
    const card = store.getCard(c.req.param("cardId"));
    if (!card) return missing(c, "Card not found.");
    const project = store.getProject(card.projectId);
    if (!project) return missing(c, "Project not found.");
    return c.json(await buildReview({ store, project, cardId: card.id, policy }));
  });

  app.get("/api/rooms", (c) => {
    const projectId = c.req.query("projectId");
    if (!projectId) return c.json({ error: { code: "invalid", message: "projectId is required." } }, 400);
    if (!store.getProject(projectId)) return missing(c, "Project not found.");
    const kind = c.req.query("kind");
    if (kind && kind !== "card" && kind !== "channel" && kind !== "dm") {
      return c.json({ error: { code: "invalid", message: "Unknown room kind." } }, 400);
    }
    return c.json(store.listRooms(projectId, kind as RoomKind | undefined));
  });

  app.post("/api/rooms", async (c) => {
    const parsed = createRoomSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const room = store.createRoom(parsed.data);
    return c.json(room, 201);
  });

  app.get("/api/rooms/:roomId", (c) => {
    const room = store.getRoom(c.req.param("roomId"));
    if (!room) return missing(c, "Room not found.");
    return c.json(room);
  });

  app.post("/api/rooms/:roomId/promote", async (c) => {
    const parsed = promoteRoomSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const result = store.promoteRoom(c.req.param("roomId"), parsed.data);
    return c.json(result, 201);
  });

  app.get("/api/rooms/:roomId/messages", (c) => {
    const room = store.getRoom(c.req.param("roomId"));
    if (!room) return missing(c, "Room not found.");
    return c.json(store.listMessages(room.id));
  });

  app.post("/api/rooms/:roomId/messages", async (c) => {
    const room = store.getRoom(c.req.param("roomId"));
    if (!room) return missing(c, "Room not found.");
    const parsed = createMessageSchema.safeParse(await readJson(c));
    if (!parsed.success) return invalid(c, parsed.error);
    const mentions = parseMentions(parsed.data.body);
    const message = store.addMessage({
      roomId: room.id,
      authorType: "human",
      authorId: localUser().id,
      authorName: localUser().name,
      body: parsed.data.body,
      mentions: mentions.map((mention) => ({
        handle: mention.handle,
        kind: mention.kind,
        adapterId: mention.adapterId,
      })),
    });
    hub.publish(room.id, { type: "message", message });
    const adapterIds = routeAgentMentions(parsed.data.body);
    if (adapterIds.length > 0) {
      await startAgentRuns({
        store,
        hub,
        registry,
        policy,
        room,
        prompt: parsed.data.body,
        adapterIds,
        sync: syncAgents,
        streamDelayMs,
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
    seed: () => seedIfEmpty(store, repoRoot),
    attachWebSocket: (server) => attachWebSocket(server, hub),
    close: () => opened.sqlite.close(),
  };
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
