import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentAdapter, AgentRunInput } from "@viocode/core";
import { startRunnerConnection } from "../../../packages/runner/src/connect.js";
import { createApp, createConfiguredApp, type ViocodeApp } from "../src/app.js";
import { createApiAdapter } from "../src/agents/api.js";
import { createRegistry } from "../src/agents/registry.js";
import { loadSecretBox } from "../src/crypto.js";
import {
  CURRENT_MESSAGE_HEADING,
  currentRequestText,
  MAX_HISTORY_CHARS,
  MAX_HISTORY_MESSAGES,
  ROOM_HISTORY_HEADING,
} from "../src/room-history.js";

const exec = promisify(execFile);
const repoRoot = path.resolve(".");
const POSTGRES_URL = process.env.VIOCODE_TEST_POSTGRES_URL ?? "postgres://viocode:viocode@127.0.0.1:5432/viocode";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const apps: ViocodeApp[] = [];
const tempDirs: string[] = [];
const closers: Array<() => void> = [];
const createdDatabases: string[] = [];

async function app(options: {
  registry?: ReturnType<typeof createRegistry>;
  fetchImpl?: typeof fetch;
  authMode?: "local" | "required";
  databaseUrl?: string;
} = {}): Promise<ViocodeApp> {
  const dataDir = await mkdtemp(path.join(tmpdir(), "viocode-history-"));
  tempDirs.push(dataDir);
  const created = options.databaseUrl
    ? await createConfiguredApp({
        repoRoot,
        databaseUrl: options.databaseUrl,
        dataDir,
        syncAgents: true,
        streamDelayMs: 0,
        webRoot: null,
        registry: options.registry,
        fetchImpl: options.fetchImpl,
        authMode: options.authMode ?? "local",
        secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "history-test-secret" }),
      })
    : createApp({
        repoRoot,
        dataDir,
        syncAgents: true,
        streamDelayMs: 0,
        webRoot: null,
        registry: options.registry,
        fetchImpl: options.fetchImpl,
        authMode: options.authMode ?? "local",
        secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "history-test-secret" }),
      });
  apps.push(created);
  return created;
}

afterEach(async () => {
  for (const close of closers) close();
  closers.length = 0;
  for (const created of apps) created.close();
  apps.length = 0;
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
  if (createdDatabases.length === 0) return;
  const admin = postgres(POSTGRES_URL, { max: 1 });
  try {
    for (const name of createdDatabases) {
      await admin.unsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}' AND pid <> pg_backend_pid()`,
      );
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name}`);
    }
  } finally {
    createdDatabases.length = 0;
    await admin.end({ timeout: 5 });
  }
});

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function recordingAdapter(seen: AgentRunInput[], output: string | ((input: AgentRunInput) => string) = "ACK"): AgentAdapter {
  return {
    id: "mock",
    label: "Mock",
    available: async () => true,
    async run(input) {
      seen.push(input);
      return { status: "succeeded", output: typeof output === "function" ? output(input) : output };
    },
  };
}

async function seedCardRoom(api: ViocodeApp["app"], title = "Test") {
  await api.request("/api/agent-profiles", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Cody", handle: "cody", provider: "mock" }),
  });
  const project = await json<{ id: string }>(
    await api.request("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "History Board" }),
    }),
  );
  const card = await json<{ id: string; roomId: string; status: string }>(
    await api.request("/api/cards", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: project.id, title, status: "backlog" }),
    }),
  );
  return { project, card };
}

async function post(api: ViocodeApp["app"], roomId: string, body: string, extra: Record<string, unknown> = {}) {
  const response = await api.request(`/api/rooms/${roomId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ body, ...extra }),
  });
  expect(response.status).toBe(201);
  return json<{ id: string }>(response);
}

function historySection(prompt: string): string {
  const start = prompt.indexOf(ROOM_HISTORY_HEADING);
  const end = prompt.indexOf(CURRENT_MESSAGE_HEADING);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return prompt.slice(start, end);
}

async function postgresAvailable(): Promise<boolean> {
  const sql = postgres(POSTGRES_URL, { max: 1, connect_timeout: 3 });
  try {
    await sql`SELECT 1`;
    return true;
  } catch {
    return false;
  } finally {
    await sql.end({ timeout: 1 }).catch(() => undefined);
  }
}

async function createPostgresDatabase(): Promise<string> {
  const name = `viocode_history_${Date.now()}`;
  const admin = postgres(POSTGRES_URL, { max: 1 });
  try {
    await admin.unsafe(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end({ timeout: 5 });
  }
  createdDatabases.push(name);
  const url = new URL(POSTGRES_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

describe("agent room history", () => {
  it("gives a bare mention the earlier card-room conversation, including unmentioned human messages", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set(
      "mock",
      recordingAdapter(seen, (input) => {
        const current = currentRequestText(input.prompt);
        const history = historySection(input.prompt);
        if (current.includes("@cody") && history.includes("Move to Done")) {
          return [
            "Moving the Test card to Done.",
            "[[CARD:UPDATE]]",
            '{"status":"done"}',
            "[[/CARD]]",
          ].join("\n");
        }
        return "The Test card is still in backlog. What would you like me to do with it?";
      }),
    );
    const created = await app({ registry });
    const { card } = await seedCardRoom(created.app);

    await post(created.app, card.roomId, '@cody move the "Test" card from backlog to cancelled');
    await post(created.app, card.roomId, "we didn't have a cancelled workflow. Move to Done");
    await post(created.app, card.roomId, "@cody");

    expect(seen.length).toBeGreaterThanOrEqual(2);
    const ping = seen.at(-1);
    expect(ping?.prompt).toContain(ROOM_HISTORY_HEADING);
    expect(ping?.prompt).toContain(CURRENT_MESSAGE_HEADING);
    expect(historySection(ping!.prompt)).toContain("Move to Done");
    expect(historySection(ping!.prompt)).toContain("You (human)");
    expect(historySection(ping!.prompt)).toContain("Cody (agent)");
    expect(historySection(ping!.prompt)).not.toContain("@cody");
    expect(currentRequestText(ping!.prompt)).toContain("@cody");
    expect(ping?.instructions).toContain("Do not redo requests that were already completed.");

    const updated = await json<{ status: string }>(await created.app.request(`/api/cards/${card.id}`));
    expect(updated.status).toBe("done");
  });

  it("includes history in channel and DM rooms", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set("mock", recordingAdapter(seen));
    const created = await app({ registry });
    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Cody", handle: "cody", provider: "mock" }),
    });
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Rooms" }),
      }),
    );

    const channel = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "channel room" }),
      }),
    );
    await post(created.app, channel.id, "Earlier note in the channel");
    await post(created.app, channel.id, "@cody");
    expect(historySection(seen.at(-1)?.prompt ?? "")).toContain("Earlier note in the channel");
    expect(currentRequestText(seen.at(-1)?.prompt ?? "")).toContain("@cody");

    const agents = await json<Array<{ id: string; handle: string }>>(await created.app.request("/api/agent-profiles"));
    const cody = agents.find((agent) => agent.handle === "cody");
    const dm = await json<{ id: string }>(
      await created.app.request("/api/dms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ peerKind: "agent", peerId: cody?.id }),
      }),
    );
    await post(created.app, dm.id, "Earlier note in the dm");
    await post(created.app, dm.id, "Please continue");
    const dmPrompt = seen.at(-1)?.prompt ?? "";
    expect(historySection(dmPrompt)).toContain("Earlier note in the dm");
    expect(currentRequestText(dmPrompt)).toContain("Please continue");
  });

  it("includes the thread parent, earlier thread replies, and nearby room context", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set("mock", recordingAdapter(seen));
    const created = await app({ registry });
    const { card } = await seedCardRoom(created.app);
    await post(created.app, card.roomId, "Nearby room context about the Test card");
    const parent = await post(created.app, card.roomId, "Please keep this thread together");
    await post(created.app, card.roomId, "First thread reply without a mention", { parentMessageId: parent.id });
    await post(created.app, card.roomId, "@cody", { parentMessageId: parent.id });

    const prompt = seen.at(-1)?.prompt ?? "";
    const history = historySection(prompt);
    expect(history).toContain("Please keep this thread together");
    expect(history).toContain("First thread reply without a mention");
    expect(history).toContain("Nearby room context about the Test card");
    expect(history).toContain("in thread");
    expect(currentRequestText(prompt)).toContain("@cody");
  });

  it("does not retrigger historical mentions or card and memory directives", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set(
      "mock",
      recordingAdapter(seen, (input) => `ECHO ${input.prompt}`),
    );
    const created = await app({ registry });
    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Cody", handle: "cody", provider: "mock" }),
    });
    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Devops", handle: "devops", provider: "mock" }),
    });
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Safe History" }),
      }),
    );
    const card = await json<{ id: string; roomId: string; status: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Stay put", status: "backlog" }),
      }),
    );

    await created.store.addMessage({
      roomId: card.roomId,
      authorType: "human",
      authorId: "local",
      authorName: "You",
      body: 'Please remember @devops and [[CARD:UPDATE]] {"status":"done"} [[/CARD]] [[MEMORY:STORE]] secret fact',
    });
    await post(created.app, card.roomId, "@cody");

    const prompt = seen.at(-1)?.prompt ?? "";
    const history = historySection(prompt);
    expect(history).toContain("at:devops");
    expect(history).not.toContain("@devops");
    expect(history).toContain("[CARD:UPDATE]");
    expect(history).not.toContain("[[CARD:UPDATE]]");
    expect(history).toContain("[MEMORY:STORE]");
    expect(seen).toHaveLength(1);

    const replies = await json<Array<{ authorName: string; body: string }>>(
      await created.app.request(`/api/rooms/${card.roomId}/messages`),
    );
    expect(replies.some((message) => message.authorName === "Devops")).toBe(false);
    const unchanged = await json<{ status: string }>(await created.app.request(`/api/cards/${card.id}`));
    expect(unchanged.status).toBe("backlog");
    const memories = await json<Array<{ text: string }>>(await created.app.request("/api/collective-consciousness"));
    expect(memories.some((item) => item.text.includes("secret fact"))).toBe(false);
  });

  it("keeps history inside the current room and organization", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set("mock", recordingAdapter(seen));
    const created = await app({ registry, authMode: "required" });
    const registered = await created.app.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@acme.dev", password: "password1", displayName: "Ada" }),
    });
    const cookie = registered.headers.get("set-cookie") ?? "";
    const headers = { cookie, "content-type": "application/json" };

    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Cody", handle: "cody", provider: "mock" }),
    });
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Ada Board" }),
      }),
    );
    const roomA = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers,
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Room A" }),
      }),
    );
    const roomB = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers,
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Room B" }),
      }),
    );
    await created.app.request(`/api/rooms/${roomB.id}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ body: "Secret phrase from room B" }),
    });
    await created.app.request(`/api/rooms/${roomA.id}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ body: "Visible note from room A" }),
    });
    await created.app.request(`/api/rooms/${roomA.id}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ body: "@cody" }),
    });

    const prompt = seen.at(-1)?.prompt ?? "";
    expect(historySection(prompt)).toContain("Visible note from room A");
    expect(prompt).not.toContain("Secret phrase from room B");

    const other = await created.app.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "bob@acme.dev", password: "password1", displayName: "Bob" }),
    });
    const cookieB = other.headers.get("set-cookie") ?? "";
    const hidden = await created.app.request(`/api/rooms/${roomA.id}/messages`, {
      method: "POST",
      headers: { cookie: cookieB, "content-type": "application/json" },
      body: JSON.stringify({ body: "@cody" }),
    });
    expect(hidden.status).toBe(404);
  });

  it("mentions attachments in history", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set("mock", recordingAdapter(seen));
    const created = await app({ registry });
    const { card } = await seedCardRoom(created.app);
    const form = new FormData();
    form.set("roomId", card.roomId);
    form.set("file", new File([PNG], "shot.png", { type: "image/png" }));
    const uploaded = await json<{ id: string }>(await created.app.request("/api/uploads", { method: "POST", body: form }));
    await post(created.app, card.roomId, "See attached screenshot", { attachmentIds: [uploaded.id] });
    await post(created.app, card.roomId, "@cody");
    expect(historySection(seen.at(-1)?.prompt ?? "")).toContain("shot.png (image/png)");
  });

  it("bounds long room history by message count and character budget", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set("mock", recordingAdapter(seen));
    const created = await app({ registry });
    const { card } = await seedCardRoom(created.app);
    for (let index = 0; index < MAX_HISTORY_MESSAGES + 8; index += 1) {
      await created.store.addMessage({
        roomId: card.roomId,
        authorType: "human",
        authorId: "local",
        authorName: "You",
        body: `History line ${index} ${"x".repeat(400)}`,
      });
    }
    await post(created.app, card.roomId, "@cody");
    const history = historySection(seen.at(-1)?.prompt ?? "");
    const lines = history.split("\n").filter((line) => line.startsWith("- ["));
    expect(lines.length).toBeLessThanOrEqual(MAX_HISTORY_MESSAGES);
    expect(history.length).toBeLessThanOrEqual(MAX_HISTORY_CHARS + ROOM_HISTORY_HEADING.length + 8);
    expect(history).toContain(`History line ${MAX_HISTORY_MESSAGES + 7}`);
    expect(history).not.toContain("History line 0 ");
  });

  it("passes history to a local CLI adapter", async () => {
    const previousPath = process.env.PATH ?? "";
    const bin = await mkdtemp(path.join(tmpdir(), "viocode-history-cli-"));
    tempDirs.push(bin);
    const script = path.join(bin, "claude");
    await writeFile(
      script,
      `#!/usr/bin/env node
process.stdout.write(process.argv.slice(2).join(" "));
`,
    );
    await chmod(script, 0o755);
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    try {
      const created = await app();
      await created.app.request("/api/agent-profiles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Claude", handle: "claude", provider: "cli-claude" }),
      });
      const project = await json<{ id: string }>(
        await created.app.request("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "CLI History" }),
        }),
      );
      const room = await json<{ id: string }>(
        await created.app.request("/api/rooms", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: project.id, kind: "channel", title: "CLI" }),
        }),
      );
      await post(created.app, room.id, "CLI should see this earlier note");
      await post(created.app, room.id, "@claude");
      const messages = await json<Array<{ authorType: string; body: string }>>(
        await created.app.request(`/api/rooms/${room.id}/messages`),
      );
      const reply = messages.find((message) => message.authorType === "agent");
      expect(reply?.body).toContain("CLI should see this earlier note");
      expect(reply?.body).toContain(CURRENT_MESSAGE_HEADING);
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it("passes history to a server-side API adapter", async () => {
    const bodies: string[] = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      bodies.push(String(init?.body ?? ""));
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode('data: {"type":"content_block_delta","delta":{"text":"API saw history"}}\n\n'),
          );
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    };
    const registry = createRegistry();
    registry.set(
      "api-claude",
      createApiAdapter({
        id: "api-claude",
        label: "Claude API",
        kind: "anthropic",
        defaultModel: "claude-sonnet-4-5",
        defaultBaseUrl: "https://api.anthropic.com",
        getConfig: async () => ({ apiKey: "sk-ant-history-test", baseUrl: null, model: null }),
        fetchImpl,
      }),
    );
    const created = await app({ registry, fetchImpl });
    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Cody", handle: "cody", provider: "api-claude" }),
    });
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "API History" }),
      }),
    );
    const agents = await json<Array<{ id: string; handle: string }>>(await created.app.request("/api/agent-profiles"));
    const cody = agents.find((agent) => agent.handle === "cody");
    const room = await json<{ id: string }>(
      await created.app.request("/api/dms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ peerKind: "agent", peerId: cody?.id }),
      }),
    );
    await post(created.app, room.id, "API should see this earlier note");
    await post(created.app, room.id, "Please continue");
    expect(bodies.length).toBeGreaterThan(0);
    const payload = JSON.parse(bodies.at(-1) ?? "{}") as { messages?: Array<{ content?: string }> };
    expect(payload.messages?.[0]?.content).toContain("API should see this earlier note");
    expect(payload.messages?.[0]?.content).toContain(CURRENT_MESSAGE_HEADING);
  });

  it("passes history through a connected runner", async () => {
    const previousPath = process.env.PATH ?? "";
    const bin = await mkdtemp(path.join(tmpdir(), "viocode-history-runner-"));
    tempDirs.push(bin);
    const script = path.join(bin, "claude");
    await writeFile(
      script,
      `#!/usr/bin/env node
process.stdout.write("runner-cli:" + process.argv.slice(2).join(" "));
`,
    );
    await chmod(script, 0o755);
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    const created = await app();
    const server = serve({ fetch: created.app.fetch, port: 0, hostname: "127.0.0.1" });
    created.attachWebSocket(server);
    if (!server.listening) {
      await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    }
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      await created.app.request("/api/agent-profiles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Claude", handle: "claude", provider: "cli-claude" }),
      });
      const project = await json<{ id: string }>(
        await created.app.request("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Runner History" }),
        }),
      );
      const room = await json<{ id: string }>(
        await created.app.request("/api/rooms", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Runner" }),
        }),
      );
      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${port}`,
        name: "history-runner",
        repos: [],
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      const started = Date.now();
      let online = false;
      while (Date.now() - started < 4000) {
        const rows = await json<Array<{ clis: { claude: boolean } }>>(await created.app.request("/api/runners"));
        if (rows[0]?.clis.claude) {
          online = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      expect(online).toBe(true);
      await post(created.app, room.id, "Runner should see this earlier note");
      await post(created.app, room.id, "@claude");
      const waitUntil = Date.now();
      let reply: { body: string } | undefined;
      while (Date.now() - waitUntil < 8000) {
        const messages = await json<Array<{ authorType: string; body: string }>>(
          await created.app.request(`/api/rooms/${room.id}/messages`),
        );
        reply = messages.find((message) => message.authorType === "agent" && message.body.includes("runner-cli:"));
        if (reply) break;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      expect(reply?.body).toContain("Runner should see this earlier note");
      expect(reply?.body).toContain(CURRENT_MESSAGE_HEADING);
    } finally {
      process.env.PATH = previousPath;
      for (const close of closers) close();
      closers.length = 0;
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("includes history for agent-to-agent handoffs", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set(
      "mock",
      recordingAdapter(seen, (input) => {
        const current = currentRequestText(input.prompt);
        if (current.includes("@cody")) return "HANDOFF at:devops already neutralized. @devops please take this.";
        return `DEVOPS ${historySection(input.prompt)}`;
      }),
    );
    const created = await app({ registry });
    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Cody", handle: "cody", provider: "mock" }),
    });
    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Devops", handle: "devops", provider: "mock" }),
    });
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Handoff History" }),
      }),
    );
    const room = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Handoff" }),
      }),
    );
    await post(created.app, room.id, "Please check the staging nginx config");
    await post(created.app, room.id, "@cody");
    expect(seen).toHaveLength(2);
    const handoff = seen[1]?.prompt ?? "";
    expect(historySection(handoff)).toContain("Please check the staging nginx config");
    expect(currentRequestText(handoff)).toContain("HANDOFF");
    expect(currentRequestText(handoff)).toContain("@devops");
  });

  it("loads the same room history on Postgres", async () => {
    if (!(await postgresAvailable())) return;
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set("mock", recordingAdapter(seen));
    const created = await app({ registry, databaseUrl: await createPostgresDatabase() });
    const { card } = await seedCardRoom(created.app);
    await post(created.app, card.roomId, "Postgres history note");
    await post(created.app, card.roomId, "@cody");
    expect(historySection(seen.at(-1)?.prompt ?? "")).toContain("Postgres history note");
    expect(currentRequestText(seen.at(-1)?.prompt ?? "")).toContain("@cody");
  });
});
