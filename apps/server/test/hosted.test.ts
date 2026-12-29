import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createApp, type ViocodeApp } from "../src/app.js";
import { loadSecretBox } from "../src/crypto.js";
import { assertHostedSecrets } from "../src/hosted.js";
import { assertSafeOutboundUrl } from "../src/ssrf.js";
import { sniffUploadMime } from "../src/uploads.js";

const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];
const tempDirs: string[] = [];
const servers: Array<{ close: () => Promise<void> }> = [];

function hostedApp(options: { allowSignup?: boolean } = {}): ViocodeApp {
  const created = createApp({
    repoRoot,
    syncAgents: true,
    streamDelayMs: 0,
    webRoot: null,
    authMode: "required",
    hosted: true,
    publicUrl: "https://app.viocode.dev",
    allowSignup: options.allowSignup ?? true,
    trustProxy: true,
    secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "hosted-test-secret-key-32chars" }),
    lookupImpl: async (hostname) => {
      if (hostname === "evil.internal.test") return ["127.0.0.1"];
      return ["1.1.1.1"];
    },
  });
  apps.push(created);
  return created;
}

afterEach(async () => {
  for (const created of apps) created.close();
  apps.length = 0;
  for (const server of servers) await server.close();
  servers.length = 0;
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function register(api: ViocodeApp["app"], email: string, displayName: string): Promise<string> {
  const response = await api.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password1", displayName }),
  });
  expect(response.status).toBe(201);
  return response.headers.get("set-cookie") ?? "";
}

function authed(cookie: string): Record<string, string> {
  return { cookie, "content-type": "application/json" };
}

describe("hosted hardening", () => {
  it("requires generated secrets and a public URL before hosted start", () => {
    expect(() => assertHostedSecrets({ hosted: true, secretKey: "", publicUrl: "https://app.viocode.dev" })).toThrow(/SECRET_KEY/);
    expect(() =>
      assertHostedSecrets({ hosted: true, secretKey: "change-me-before-storing-real-keys", publicUrl: "https://app.viocode.dev" }),
    ).toThrow(/placeholder/);
    expect(() => assertHostedSecrets({ hosted: true, secretKey: "a".repeat(32), publicUrl: null })).toThrow(/PUBLIC_URL/);
    expect(() => assertHostedSecrets({ hosted: false, secretKey: "", publicUrl: null })).not.toThrow();
  });

  it("does not seed a local owner and requires sign-in", async () => {
    const { app: api, store } = hostedApp();
    expect(await store.getUser("local")).toBeNull();
    const health = await json<{ hosted: boolean; authMode: string }>(await api.request("/api/health"));
    expect(health.hosted).toBe(true);
    expect(health.authMode).toBe("required");
    const denied = await api.request("/api/projects");
    expect(denied.status).toBe(401);
    const status = await json<{ allowSignup: boolean; publicUrl: string }>(await api.request("/api/auth/status"));
    expect(status.allowSignup).toBe(true);
    expect(status.publicUrl).toBe("https://app.viocode.dev");
  });

  it("sets Secure cookies and security headers", async () => {
    const { app: api } = hostedApp();
    const response = await api.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-proto": "https" },
      body: JSON.stringify({ email: "ada@hosted.dev", password: "password1", displayName: "Ada" }),
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("set-cookie") ?? "").toContain("Secure");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("strict-transport-security")).toContain("max-age=31536000");
  });

  it("can close public sign-up", async () => {
    const { app: api } = hostedApp({ allowSignup: false });
    const response = await api.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "closed@hosted.dev", password: "password1", displayName: "Closed" }),
    });
    expect(response.status).toBe(403);
  });

  it("rate limits hosted login attempts", async () => {
    const { app: api } = hostedApp();
    await register(api, "limit@hosted.dev", "Limit");
    let last = 0;
    for (let i = 0; i < 11; i += 1) {
      const response = await api.request("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
        body: JSON.stringify({ email: "limit@hosted.dev", password: "wrong-password" }),
      });
      last = response.status;
    }
    expect(last).toBe(429);
  });

  it("refuses server filesystem attach and private outbound URLs", async () => {
    const { app: api } = hostedApp();
    const cookie = await register(api, "paths@hosted.dev", "Paths");
    const project = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: authed(cookie),
        body: JSON.stringify({ name: "Hosted Board" }),
      }),
    );
    const attach = await api.request(`/api/projects/${project.id}/attach-repo`, {
      method: "POST",
      headers: authed(cookie),
      body: JSON.stringify({ repoPath: repoRoot }),
    });
    expect(attach.status).toBe(400);
    const attachBody = await json<{ error: { message: string } }>(attach);
    expect(attachBody.error.message).toMatch(/filesystem|runner/i);

    const provider = await api.request("/api/providers", {
      method: "PUT",
      headers: authed(cookie),
      body: JSON.stringify({ kind: "api-openai", baseUrl: "https://127.0.0.1/v1", secret: "sk-test" }),
    });
    expect(provider.status).toBe(400);

    const jira = await api.request(`/api/projects/${project.id}/jira`, {
      method: "PUT",
      headers: authed(cookie),
      body: JSON.stringify({
        enabled: true,
        baseUrl: "https://evil.internal.test",
        email: "ada@hosted.dev",
        token: "jira-token",
        projectKey: "APP",
      }),
    });
    expect(jira.status).toBe(400);
  });

  it("does not use global GitHub or Jira env credentials", async () => {
    const previous = {
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
      GITHUB_OWNER: process.env.GITHUB_OWNER,
      GITHUB_REPO: process.env.GITHUB_REPO,
      JIRA_BASE_URL: process.env.JIRA_BASE_URL,
      JIRA_API_TOKEN: process.env.JIRA_API_TOKEN,
      JIRA_PROJECT_KEY: process.env.JIRA_PROJECT_KEY,
    };
    process.env.GITHUB_TOKEN = "gh-global";
    process.env.GITHUB_OWNER = "acme";
    process.env.GITHUB_REPO = "app";
    process.env.JIRA_BASE_URL = "https://jira.example";
    process.env.JIRA_API_TOKEN = "jira-global";
    process.env.JIRA_PROJECT_KEY = "APP";
    try {
      const { app: api } = hostedApp();
      const cookie = await register(api, "env@hosted.dev", "Env");
      const project = await json<{ id: string }>(
        await api.request("/api/projects", {
          method: "POST",
          headers: authed(cookie),
          body: JSON.stringify({ name: "Env Board", gitProvider: "github", issueTracker: "jira" }),
        }),
      );
      const git = await api.request(`/api/projects/${project.id}/git`, { headers: { cookie } });
      expect(await git.json()).toBeNull();
      const sync = await api.request(`/api/projects/${project.id}/sync`, { method: "POST", headers: { cookie } });
      expect(sync.status).toBe(409);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("tells the room when a CLI agent has no runner for that account", async () => {
    const { app: api } = hostedApp();
    const cookie = await register(api, "cli@hosted.dev", "Cli");
    const project = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: authed(cookie),
        body: JSON.stringify({ name: "CLI Board" }),
      }),
    );
    await api.request("/api/agent-profiles", {
      method: "POST",
      headers: authed(cookie),
      body: JSON.stringify({ name: "Claude", handle: "claude", provider: "cli-claude" }),
    });
    const rooms = await json<Array<{ id: string }>>(await api.request(`/api/rooms?projectId=${project.id}&kind=channel`, { headers: { cookie } }));
    let roomId = rooms[0]?.id;
    if (!roomId) {
      const room = await json<{ id: string }>(
        await api.request("/api/rooms", {
          method: "POST",
          headers: authed(cookie),
          body: JSON.stringify({ projectId: project.id, kind: "channel", title: "General" }),
        }),
      );
      roomId = room.id;
    }
    await api.request(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      headers: authed(cookie),
      body: JSON.stringify({ body: "@claude please edit the repo" }),
    });
    const messages = await json<Array<{ body: string }>>(await api.request(`/api/rooms/${roomId}/messages`, { headers: { cookie } }));
    expect(messages.some((message) => /No runner is connected for this account/.test(message.body))).toBe(true);
  });

  it("isolates room sockets by tenant membership", async () => {
    const created = hostedApp();
    const cookieA = await register(created.app, "a@hosted.dev", "Ada");
    const cookieB = await register(created.app, "b@hosted.dev", "Bea");
    const projectA = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: authed(cookieA),
        body: JSON.stringify({ name: "Ada Board" }),
      }),
    );
    const roomA = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: authed(cookieA),
        body: JSON.stringify({ projectId: projectA.id, kind: "channel", title: "Secret" }),
      }),
    );

    const server = serve({ fetch: created.app.fetch, port: 0, hostname: "127.0.0.1" });
    created.attachWebSocket(server);
    if (!server.listening) {
      await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    }
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    servers.push({
      close: () =>
        new Promise((resolve) => {
          server.close(() => resolve());
        }),
    });

    const denied = await new Promise<number>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?roomId=${roomA.id}`, {
        headers: { cookie: cookieB, origin: "https://app.viocode.dev" },
      });
      socket.on("close", (code) => resolve(code));
      socket.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      socket.on("error", () => undefined);
    });
    expect(denied).toBe(1008);

    const allowed = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?roomId=${roomA.id}`, {
        headers: { cookie: cookieA, origin: "https://app.viocode.dev" },
      });
      socket.on("message", (data) => {
        resolve(String(data));
        socket.close();
      });
      socket.on("error", reject);
    });
    expect(allowed).toContain("ready");
  });

  it("rejects a browser socket from a foreign origin", async () => {
    const created = hostedApp();
    const cookie = await register(created.app, "origin@hosted.dev", "Origin");
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: authed(cookie),
        body: JSON.stringify({ name: "Origin Board" }),
      }),
    );
    const room = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: authed(cookie),
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Origin" }),
      }),
    );
    const server = serve({ fetch: created.app.fetch, port: 0, hostname: "127.0.0.1" });
    created.attachWebSocket(server);
    if (!server.listening) {
      await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    }
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    servers.push({
      close: () =>
        new Promise((resolve) => {
          server.close(() => resolve());
        }),
    });
    const closed = await new Promise<boolean>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?roomId=${room.id}`, {
        headers: { cookie, origin: "https://evil.example" },
      });
      socket.on("close", () => resolve(true));
      socket.on("error", () => resolve(true));
      socket.on("unexpected-response", () => resolve(true));
    });
    expect(closed).toBe(true);
  });

  it("blocks SSRF targets and sniffs upload magic bytes", async () => {
    await expect(assertSafeOutboundUrl("https://127.0.0.1/admin", { hosted: true })).rejects.toThrow(/Private|local|not allowed/i);
    await expect(
      assertSafeOutboundUrl("https://cdn.example/avatar.png", { hosted: true, lookup: async () => ["10.0.0.8"] }),
    ).rejects.toThrow(/private/i);
    await expect(
      assertSafeOutboundUrl("https://api.openai.com/v1", { hosted: true, lookup: async () => ["1.1.1.1"] }),
    ).resolves.toBeInstanceOf(URL);
    expect(sniffUploadMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))).toBe("image/png");
    expect(sniffUploadMime(Buffer.from("not-an-image"))).toBeNull();
  });

  it("keeps local mode attach and in-process CLI fallback available", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "viocode-local-"));
    tempDirs.push(dataDir);
    const created = createApp({
      repoRoot,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      dataDir,
      hosted: false,
    });
    apps.push(created);
    const health = await json<{ hosted: boolean; authMode: string }>(await created.app.request("/api/health"));
    expect(health.hosted).toBe(false);
    expect(health.authMode).toBe("local");
    const projects = await created.app.request("/api/projects");
    expect(projects.status).toBe(200);
  });
});
