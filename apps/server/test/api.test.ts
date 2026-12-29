import { afterEach, describe, expect, it } from "vitest";
import path from "node:path";
import { serve } from "@hono/node-server";
import { WebSocket } from "ws";
import { createApp, type ViocodeApp } from "../src/app.js";

const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];

function app(): ViocodeApp {
  const created = createApp({ repoRoot, syncAgents: true, streamDelayMs: 0, webRoot: null });
  apps.push(created);
  return created;
}

afterEach(() => {
  for (const created of apps) created.close();
  apps.length = 0;
});

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

describe("server API", () => {
  it("reports health", async () => {
    const { app: api } = app();
    const response = await api.request("/api/health");
    expect(response.status).toBe(200);
    expect(await json(response)).toMatchObject({ ok: true, service: "viocode" });
  });

  it("creates a project, a card, and lists the board", async () => {
    const { app: api } = app();
    const projectResponse = await api.request("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Demo" }),
    });
    expect(projectResponse.status).toBe(201);
    const project = await json<{ id: string; slug: string }>(projectResponse);
    expect(project.slug).toBe("demo");

    const cardResponse = await api.request("/api/cards", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: project.id, title: "Ship the board", status: "in_progress" }),
    });
    expect(cardResponse.status).toBe(201);
    const card = await json<{ id: string; roomId: string; branchName: string; status: string }>(cardResponse);
    expect(card.roomId).toBeTruthy();
    expect(card.branchName.startsWith("viocode/card-")).toBe(true);
    expect(card.status).toBe("in_progress");

    const board = await json<{ columns: Array<{ id: string; cards: Array<{ id: string }> }> }>(
      await api.request(`/api/projects/${project.id}/board`),
    );
    expect(board.columns.find((column) => column.id === "in_progress")?.cards.map((item) => item.id)).toContain(card.id);
  });

  it("moves a card between columns", async () => {
    const { app: api } = app();
    const project = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Flow" }),
      }),
    );
    const card = await json<{ id: string }>(
      await api.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Move me" }),
      }),
    );
    const updated = await json<{ status: string }>(
      await api.request(`/api/cards/${card.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "done" }),
      }),
    );
    expect(updated.status).toBe("done");
  });

  it("posts a channel message, promotes the room, and keeps the timeline", async () => {
    const { app: api } = app();
    const project = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Rooms" }),
      }),
    );
    const room = await json<{ id: string; kind: string }>(
      await api.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Launch thread" }),
      }),
    );
    expect(room.kind).toBe("channel");
    const posted = await api.request(`/api/rooms/${room.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "Let's turn this into work." }),
    });
    expect(posted.status).toBe(201);

    const promoted = await json<{ card: { id: string; roomId: string }; room: { kind: string } }>(
      await api.request(`/api/rooms/${room.id}/promote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(promoted.room.kind).toBe("card");
    expect(promoted.card.roomId).toBe(room.id);

    const messages = await json<Array<{ body: string }>>(await api.request(`/api/rooms/${room.id}/messages`));
    expect(messages.map((message) => message.body)).toContain("Let's turn this into work.");

    const board = await json<{ columns: Array<{ id: string; cards: Array<{ id: string }> }> }>(
      await api.request(`/api/projects/${project.id}/board`),
    );
    expect(board.columns.find((column) => column.id === "backlog")?.cards.map((card) => card.id)).toContain(promoted.card.id);

    const again = await api.request(`/api/rooms/${room.id}/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(again.status).toBe(409);
  });

  it("streams a mock agent reply and records guardrail decisions", async () => {
    const { app: api } = app();
    const project = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Agents" }),
      }),
    );
    const card = await json<{ id: string; roomId: string }>(
      await api.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Ask the mock" }),
      }),
    );
    const posted = await api.request(`/api/rooms/${card.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock draft a fix" }),
    });
    expect(posted.status).toBe(201);

    const messages = await json<Array<{ authorType: string; body: string }>>(
      await api.request(`/api/rooms/${card.roomId}/messages`),
    );
    expect(messages.some((message) => message.authorType === "agent" && message.body.includes("Mock agent."))).toBe(true);
    const summary = messages.find((message) => message.authorName === "Guardrails");
    expect(summary?.body).toContain(".env denied");
    expect(summary?.body).toContain("requires human approval");

    const review = await json<{ source: string; files: unknown[]; guardrails: { events: Array<{ decision: string }> } }>(
      await api.request(`/api/cards/${card.id}/review`),
    );
    expect(review.source).toBe("preview");
    expect(review.files.length).toBeGreaterThan(0);
    expect(review.guardrails.events.some((event) => event.decision === "deny")).toBe(true);
    expect(review.guardrails.events.some((event) => event.decision === "hold")).toBe(true);
  });

  it("creates a DM and rejects an empty message", async () => {
    const { app: api } = app();
    const agent = await json<{ id: string }>(
      await api.request("/api/agent-profiles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Mock", handle: "mock", provider: "mock" }),
      }),
    );
    const room = await json<{ id: string; kind: string; projectId: string | null }>(
      await api.request("/api/dms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ peerKind: "agent", peerId: agent.id }),
      }),
    );
    expect(room.kind).toBe("dm");
    expect(room.projectId).toBeNull();
    const empty = await api.request(`/api/rooms/${room.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "   " }),
    });
    expect(empty.status).toBe(400);
  });

  it("pushes agent tokens to a room websocket", async () => {
    const created = app();
    const server = serve({ fetch: created.app.fetch, port: 0, hostname: "127.0.0.1" });
    created.attachWebSocket(server);
    if (!server.listening) {
      await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    }
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const project = await json<{ id: string }>(
        await created.app.request("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Live" }),
        }),
      );
      const card = await json<{ roomId: string }>(
        await created.app.request("/api/cards", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: project.id, title: "Stream" }),
        }),
      );
      const frames: Array<{ type?: string }> = [];
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?roomId=${card.roomId}`);
      await new Promise<void>((resolve, reject) => {
        socket.on("open", () => resolve());
        socket.on("error", reject);
      });
      socket.on("message", (data) => {
        frames.push(JSON.parse(String(data)) as { type?: string });
      });
      const posted = await created.app.request(`/api/rooms/${card.roomId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "@mock hello from the socket" }),
      });
      expect(posted.status).toBe(201);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(frames.some((frame) => frame.type === "agent" || frame.type === "message")).toBe(true);
      socket.close();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("lists adapters and keeps native sync local", async () => {
    const { app: api } = app();
    const agents = await json<Array<{ id: string; available: boolean }>>(await api.request("/api/agents"));
    expect(agents.map((agent) => agent.id)).toEqual(["mock", "cli-claude", "cli-codex", "cli-opencode", "api-claude", "api-openai", "api-codex"]);
    expect(agents.find((agent) => agent.id === "mock")?.available).toBe(true);

    const project = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Tracker", issueTracker: "jira" }),
      }),
    );
    const sync = await api.request(`/api/projects/${project.id}/sync`, { method: "POST" });
    expect(sync.status).toBe(409);
  });
});
