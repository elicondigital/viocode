import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { AgentAdapter, AgentRunInput } from "@viocode/core";
import { createApp, createConfiguredApp, type ViocodeApp } from "../src/app.js";
import { createRegistry } from "../src/agents/registry.js";

const repoRoot = process.cwd();
const apps: ViocodeApp[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const created of apps) created.close();
  apps.length = 0;
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function listen(created: ViocodeApp): Promise<{ port: number; close: () => Promise<void> }> {
  const server = serve({ fetch: created.app.fetch, port: 0, hostname: "127.0.0.1" });
  created.attachWebSocket(server);
  if (!server.listening) {
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  }
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function delayedMock(delayMs: number, seen: AgentRunInput[]): AgentAdapter {
  return {
    id: "mock",
    label: "Mock",
    available: async () => true,
    async run(input, sink) {
      seen.push(input);
      sink.emit({ type: "status", status: "running" });
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      const output = `done:${seen.length}:${input.prompt.includes("second") ? "second" : "first"}`;
      sink.emit({ type: "token", text: output });
      return { status: "succeeded", output };
    },
  };
}

describe("live chat reliability", () => {
  it("sends keepalive ping frames on the room socket", async () => {
    const created = createApp({ repoRoot, syncAgents: true, streamDelayMs: 0, webRoot: null, wsPingIntervalMs: 40 });
    apps.push(created);
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Ping" }),
      }),
    );
    const room = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "general" }),
      }),
    );
    const server = await listen(created);
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws?roomId=${room.id}`);
      const ping = await new Promise<{ type?: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timed out waiting for ping")), 1000);
        socket.on("message", (data) => {
          const payload = JSON.parse(String(data)) as { type?: string };
          if (payload.type === "ping") {
            clearTimeout(timer);
            resolve(payload);
          }
        });
        socket.on("error", reject);
      });
      expect(ping.type).toBe("ping");
      socket.close();
    } finally {
      await server.close();
    }
  });

  it("queues a second run for the same agent and uses updated history", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set("mock", delayedMock(250, seen));
    const created = createApp({
      repoRoot,
      syncAgents: false,
      streamDelayMs: 0,
      webRoot: null,
      registry,
    });
    apps.push(created);
    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Mock", handle: "mock", provider: "mock" }),
    });
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Queue" }),
      }),
    );
    const room = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "general" }),
      }),
    );
    const first = created.app.request(`/api/rooms/${room.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock first task" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = created.app.request(`/api/rooms/${room.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock second task" }),
    });
    await Promise.all([first, second]);
    const queuedStarted = Date.now();
    let active: Array<{ status: string; handle: string }> = [];
    while (Date.now() - queuedStarted < 2000) {
      active = await json<Array<{ status: string; handle: string }>>(
        await created.app.request(`/api/rooms/${room.id}/agent-runs`),
      );
      if (active.some((run) => run.status === "queued" && run.handle === "mock")) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(active.some((run) => run.status === "queued" && run.handle === "mock")).toBe(true);
    const started = Date.now();
    while (Date.now() - started < 4000) {
      const messages = await json<Array<{ authorType: string; body: string }>>(
        await created.app.request(`/api/rooms/${room.id}/messages`),
      );
      if (messages.filter((item) => item.authorType === "agent").length >= 2) break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    expect(seen).toHaveLength(2);
    expect(seen[1]?.prompt).toContain("first task");
    expect(seen[1]?.prompt).toContain("second task");
    const leftover = await json<unknown[]>(await created.app.request(`/api/rooms/${room.id}/agent-runs`));
    expect(leftover).toEqual([]);
  });

  it("fails interrupted runs when the server starts again", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "viocode-live-chat-"));
    tempDirs.push(dataDir);
    const databaseFile = path.join(dataDir, "viocode.sqlite");
    const first = await createConfiguredApp({
      repoRoot,
      dataDir,
      databaseFile,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
    });
    const project = await json<{ id: string }>(
      await first.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Restart" }),
      }),
    );
    const room = await json<{ id: string }>(
      await first.app.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "general" }),
      }),
    );
    await first.store.createAgentRun({
      roomId: room.id,
      cardId: null,
      adapterId: "mock",
      prompt: "stuck",
      handle: "mock",
      name: "Mock",
    });
    first.close();
    const second = await createConfiguredApp({
      repoRoot,
      dataDir,
      databaseFile,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
    });
    apps.push(second);
    const active = await json<unknown[]>(await second.app.request("/api/agent-runs/active"));
    expect(active).toEqual([]);
  });
});
