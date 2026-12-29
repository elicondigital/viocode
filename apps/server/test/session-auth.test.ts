import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createApp, type ViocodeApp } from "../src/app.js";

const repoRoot = process.cwd();
const apps: ViocodeApp[] = [];

function app(): ViocodeApp {
  const created = createApp({
    repoRoot,
    syncAgents: true,
    streamDelayMs: 0,
    webRoot: null,
    materializeWorktrees: false,
    authMode: "required",
  });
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

function cookiePair(setCookie: string): string {
  return setCookie.split(";")[0] ?? "";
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

describe("browser session cookies", () => {
  it("sets an HttpOnly SameSite=Lax cookie without Secure on plain HTTP", async () => {
    const created = app();
    const server = await listen(created);
    try {
      const login = await fetch(`http://127.0.0.1:${server.port}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "ada@acme.dev", password: "password1", displayName: "Ada" }),
      });
      expect(login.status).toBe(201);
      const setCookie = login.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain("viocode_session=");
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Lax/i);
      expect(setCookie).toMatch(/Path=\//i);
      expect(setCookie).not.toMatch(/Secure/i);
    } finally {
      await server.close();
    }
  });

  it("round-trips a cookie session through /api/auth/me and tenant APIs", async () => {
    const created = app();
    const registered = await created.app.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@acme.dev", password: "password1", displayName: "Ada" }),
    });
    expect(registered.status).toBe(201);
    const cookie = cookiePair(registered.headers.get("set-cookie") ?? "");
    const me = await created.app.request("/api/auth/me", { headers: { cookie } });
    expect(me.status).toBe(200);
    const orgs = await json<Array<{ id: string }>>(await created.app.request("/api/organizations", { headers: { cookie } }));
    expect(orgs.length).toBeGreaterThan(0);
    const projects = await created.app.request("/api/projects", { headers: { cookie } });
    expect(projects.status).toBe(200);
  });
});

describe("websocket auth paths", () => {
  it("accepts cookie sessions on /ws and runner tokens on /ws/runner", async () => {
    const created = app();
    const registered = await created.app.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@acme.dev", password: "password1", displayName: "Ada" }),
    });
    const cookie = cookiePair(registered.headers.get("set-cookie") ?? "");
    const sessionToken = cookie.split("=")[1] ?? "";
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ name: "Auth Board" }),
      }),
    );
    const room = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "general" }),
      }),
    );
    const tokenResponse = await json<{ token: string }>(
      await created.app.request("/api/auth/tokens", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({}),
      }),
    );
    const server = await listen(created);
    try {
      const ui = new WebSocket(`ws://127.0.0.1:${server.port}/ws?roomId=${room.id}`, {
        headers: { cookie },
      });
      const ready = await new Promise<{ type?: string }>((resolve, reject) => {
        ui.on("message", (data) => resolve(JSON.parse(String(data)) as { type?: string }));
        ui.on("error", reject);
        ui.on("close", (code, reason) => reject(new Error(`ui socket closed ${code} ${reason.toString()}`)));
      });
      expect(ready.type).toBe("ready");
      ui.close();

      const cookieAsRunner = new WebSocket(`ws://127.0.0.1:${server.port}/ws/runner`, {
        headers: { authorization: `Bearer ${sessionToken}` },
      });
      const cookieRejected = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
        cookieAsRunner.on("close", (code, reason) => resolve({ code, reason: reason.toString() }));
        cookieAsRunner.on("error", reject);
      });
      expect(cookieRejected.code).toBe(1008);
      expect(cookieRejected.reason).toBe("Runner token rejected");

      const runner = new WebSocket(`ws://127.0.0.1:${server.port}/ws/runner`, {
        headers: { authorization: `Bearer ${tokenResponse.token}` },
      });
      const welcome = await new Promise<{ type?: string }>((resolve, reject) => {
        runner.on("open", () => {
          runner.send(
            JSON.stringify({
              type: "runner:hello",
              runnerId: "rnr_test",
              name: "session-auth",
              hostname: "test",
              clis: { claude: false, codex: false, opencode: false, git: true },
              repos: [],
            }),
          );
        });
        runner.on("message", (data) => resolve(JSON.parse(String(data)) as { type?: string }));
        runner.on("error", reject);
        runner.on("close", (code, reason) => reject(new Error(`runner socket closed ${code} ${reason.toString()}`)));
      });
      expect(welcome.type).toBe("runner:welcome");
      runner.close();
    } finally {
      await server.close();
    }
  });

  it("rejects a UI websocket without a cookie when auth is required", async () => {
    const created = app();
    const server = await listen(created);
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws?roomId=rom_missing`);
      const closed = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
        socket.on("close", (code, reason) => resolve({ code, reason: reason.toString() }));
        socket.on("error", reject);
      });
      expect(closed.code).toBe(1008);
      expect(closed.reason).toBe("Sign in required");
    } finally {
      await server.close();
    }
  });
});
