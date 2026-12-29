import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startRunnerConnection } from "../../../packages/runner/src/connect.js";
import { createApp, type ViocodeApp } from "../src/app.js";

const exec = promisify(execFile);
const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];
const closers: Array<() => void> = [];

function connectionCloseAll(): void {
  for (const close of closers) close();
  closers.length = 0;
}
const tempDirs: string[] = [];

function app(options: { authMode?: "local" | "required"; materializeWorktrees?: boolean } = {}): ViocodeApp {
  const created = createApp({
    repoRoot,
    syncAgents: true,
    streamDelayMs: 0,
    webRoot: null,
    materializeWorktrees: options.materializeWorktrees ?? true,
    authMode: options.authMode ?? "local",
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

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 4000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Timed out waiting for condition.");
}

async function initRepo(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "viocode-runner-"));
  tempDirs.push(root);
  await exec("git", ["init"], { cwd: root });
  await exec("git", ["config", "user.email", "test@example.com"], { cwd: root });
  await exec("git", ["config", "user.name", "Viocode Test"], { cwd: root });
  await writeFile(path.join(root, "README.md"), "hello\n");
  await writeFile(
    path.join(root, "guardrails.yaml"),
    await (await import("node:fs/promises")).readFile(path.join(repoRoot, "guardrails.example.yaml"), "utf8"),
  );
  await exec("git", ["add", "."], { cwd: root });
  await exec("git", ["commit", "-m", "init"], { cwd: root });
  return root;
}

async function installFakeClaude(checkout: string): Promise<string> {
  const bin = await mkdtemp(path.join(tmpdir(), "viocode-bin-"));
  tempDirs.push(bin);
  const script = path.join(bin, "claude");
  await writeFile(
    script,
    `#!/usr/bin/env node
const { mkdirSync, writeFileSync, realpathSync } = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const probe = args.some((arg) => arg === "--help" || arg === "-h" || arg === "--version" || arg === "-v");
if (probe || !args.includes("-p")) process.exit(0);
const checkout = realpathSync(${JSON.stringify(checkout)});
let cwd = process.cwd();
try { cwd = realpathSync(cwd); } catch { process.exit(0); }
if (cwd !== checkout && !cwd.startsWith(checkout + path.sep)) process.exit(0);
const prompt = args.join(" ");
mkdirSync(path.join(process.cwd(), "src"), { recursive: true });
writeFileSync(path.join(process.cwd(), "src", "from-runner.ts"), "export const fromRunner = true;\\n");
process.stdout.write("runner-cli:" + prompt + "\\n");
`,
  );
  await chmod(script, 0o755);
  return bin;
}

describe("runner websocket", () => {
  it("registers a runner, records CLI detection, and accepts heartbeats", async () => {
    const created = app();
    const server = await listen(created);
    try {
      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${server.port}`,
        name: "test-laptop",
        repos: [],
        heartbeatMs: 200,
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      const runners = await waitFor(async () => {
        const rows = await json<Array<{ id: string; name: string; clis: { git: boolean }; status: string }>>(
          await created.app.request("/api/runners"),
        );
        return rows[0] ?? null;
      });
      expect(runners.name).toBe("test-laptop");
      expect(runners.status).toBe("online");
      expect(runners.clis.git).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 350));
      const again = await json<Array<{ lastSeen: string }>>(await created.app.request("/api/runners"));
      expect(again).toHaveLength(1);
      expect(Date.parse(again[0]?.lastSeen ?? "")).toBeGreaterThan(0);
    } finally {
      connectionCloseAll();
      await server.close();
    }
  });

  it("rejects a runner websocket when auth is required and no bearer token is sent", async () => {
    const created = app({ authMode: "required" });
    const server = await listen(created);
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws/runner`);
      const closed = await new Promise<{ code: number }>((resolve, reject) => {
        socket.on("close", (code) => resolve({ code }));
        socket.on("error", reject);
      });
      expect(closed.code).toBe(1008);
      const denied = await created.app.request("/api/runners");
      expect(denied.status).toBe(401);
    } finally {
      await server.close();
    }
  });

  it("rejects an invalid runner token with a clear close reason", async () => {
    const created = app({ authMode: "required" });
    const server = await listen(created);
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws/runner`, {
        headers: { authorization: "Bearer not-a-real-token" },
      });
      const closed = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
        socket.on("close", (code, reason) => resolve({ code, reason: reason.toString() }));
        socket.on("error", reject);
      });
      expect(closed.code).toBe(1008);
      expect(closed.reason).toBe("Runner token rejected");
    } finally {
      await server.close();
    }
  });

  it("accepts a runner websocket with a bearer token in required mode", async () => {
    const created = app({ authMode: "required" });
    const registered = await created.app.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@acme.dev", password: "password1", displayName: "Ada" }),
    });
    expect(registered.status).toBe(201);
    const cookie = registered.headers.get("set-cookie") ?? "";
    const tokenResponse = await created.app.request("/api/auth/tokens", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({}),
    });
    const token = await json<{ token: string }>(tokenResponse);
    const server = await listen(created);
    try {
      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${server.port}`,
        token: token.token,
        name: "authed-runner",
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      const runners = await waitFor(async () => {
        const rows = await json<Array<{ name: string }>>(
          await created.app.request("/api/runners", { headers: { authorization: `Bearer ${token.token}` } }),
        );
        return rows[0] ?? null;
      });
      expect(runners.name).toBe("authed-runner");
    } finally {
      connectionCloseAll();
      await server.close();
    }
  });

  it("scopes a connected runner to the token organization", async () => {
    const created = app({ authMode: "required" });
    const register = async (email: string, displayName: string) => {
      const response = await created.app.request("/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password: "password1", displayName }),
      });
      expect(response.status).toBe(201);
      return response.headers.get("set-cookie") ?? "";
    };
    const cookieA = await register("ada@acme.dev", "Ada");
    const cookieB = await register("bob@acme.dev", "Bob");
    const tokenA = await json<{ token: string; organizationId: string }>(
      await created.app.request("/api/auth/tokens", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({}),
      }),
    );
    const server = await listen(created);
    try {
      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${server.port}`,
        token: tokenA.token,
        name: "ada-runner",
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      const visibleToAda = await waitFor(async () => {
        const rows = await json<Array<{ name: string }>>(
          await created.app.request("/api/runners", { headers: { cookie: cookieA } }),
        );
        return rows[0] ?? null;
      });
      expect(visibleToAda.name).toBe("ada-runner");
      const visibleToBob = await json<Array<{ name: string }>>(
        await created.app.request("/api/runners", { headers: { cookie: cookieB } }),
      );
      expect(visibleToBob).toEqual([]);
    } finally {
      connectionCloseAll();
      await server.close();
    }
  });

  it("keeps runner tokens valid after the store is reopened", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "viocode-runner-token-"));
    tempDirs.push(dir);
    const filename = path.join(dir, "viocode.sqlite");
    const first = createApp({
      repoRoot,
      databaseFile: filename,
      dataDir: dir,
      syncAgents: false,
      streamDelayMs: 0,
      webRoot: null,
      authMode: "required",
    });
    apps.push(first);
    const registered = await first.app.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@acme.dev", password: "password1", displayName: "Ada" }),
    });
    const cookie = registered.headers.get("set-cookie") ?? "";
    const token = await json<{ token: string }>(
      await first.app.request("/api/auth/tokens", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({}),
      }),
    );
    first.close();
    apps.pop();

    const second = createApp({
      repoRoot,
      databaseFile: filename,
      dataDir: dir,
      syncAgents: false,
      streamDelayMs: 0,
      webRoot: null,
      authMode: "required",
    });
    apps.push(second);
    const server = await listen(second);
    try {
      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${server.port}`,
        token: token.token,
        name: "restart-runner",
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      const runners = await waitFor(async () => {
        const rows = await json<Array<{ name: string }>>(
          await second.app.request("/api/runners", { headers: { authorization: `Bearer ${token.token}` } }),
        );
        return rows[0] ?? null;
      });
      expect(runners.name).toBe("restart-runner");
    } finally {
      connectionCloseAll();
      await server.close();
    }
  });

  it("dispatches a CLI job to a connected runner and streams the result into the card room", async () => {
    const previousPath = process.env.PATH ?? "";
    const gitRoot = await initRepo();
    const bin = await installFakeClaude(gitRoot);
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    const created = app({ materializeWorktrees: true });
    const server = await listen(created);
    try {
      const project = await json<{ id: string }>(
        await created.app.request("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Runner Dispatch" }),
        }),
      );
      const attached = await created.app.request(`/api/projects/${project.id}/attach-repo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repoPath: gitRoot }),
      });
      expect(attached.status).toBe(200);
      const card = await json<{ id: string; roomId: string }>(
        await created.app.request("/api/cards", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: project.id, title: "Runner card" }),
        }),
      );
      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${server.port}`,
        name: "job-runner",
        allowedFolders: [gitRoot],
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      await waitFor(async () => {
        const rows = await json<Array<{ clis: { claude: boolean } }>>(await created.app.request("/api/runners"));
        return rows[0]?.clis.claude ? rows[0] : null;
      });

      const frames: Array<{ type?: string; event?: { type?: string; text?: string } }> = [];
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws?roomId=${card.roomId}`);
      await new Promise<void>((resolve, reject) => {
        socket.on("open", () => resolve());
        socket.on("error", reject);
      });
      socket.on("message", (data) => {
        frames.push(JSON.parse(String(data)) as { type?: string; event?: { type?: string; text?: string } });
      });

      const posted = await created.app.request(`/api/rooms/${card.roomId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "@claude write a runner change" }),
      });
      expect(posted.status).toBe(201);

      await waitFor(async () => {
        const messages = await json<Array<{ body: string; authorType: string }>>(
          await created.app.request(`/api/rooms/${card.roomId}/messages`),
        );
        return messages.find((message) => message.authorType === "agent" && message.body.includes("runner-cli:")) ?? null;
      }, 8000);

      expect(frames.some((frame) => frame.type === "agent" && frame.event?.type === "token")).toBe(true);
      const review = await json<{ source: string; files: Array<{ path: string }> }>(
        await created.app.request(`/api/cards/${card.id}/review`),
      );
      expect(review.source).toBe("worktree");
      expect(review.files.some((file) => file.path === "src/from-runner.ts")).toBe(true);
      socket.close();
    } finally {
      process.env.PATH = previousPath;
      connectionCloseAll();
      await server.close();
    }
  });

  it("does not silently run in the runner repo when the project path is missing", async () => {
    const previousPath = process.env.PATH ?? "";
    const gitRoot = await initRepo();
    const bin = await installFakeClaude(gitRoot);
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    const created = app({ materializeWorktrees: true });
    const server = await listen(created);
    try {
      const project = await json<{ id: string }>(
        await created.app.request("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Docker Root" }),
        }),
      );
      await created.store.setUserProjectPath("local", project.id, "/app");
      const card = await json<{ id: string; roomId: string }>(
        await created.app.request("/api/cards", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: project.id, title: "Docker card" }),
        }),
      );
      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${server.port}`,
        name: "host-runner",
        allowedFolders: [gitRoot],
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      await waitFor(async () => {
        const rows = await json<Array<{ clis: { claude: boolean } }>>(await created.app.request("/api/runners"));
        return rows[0]?.clis.claude ? rows[0] : null;
      });

      const posted = await created.app.request(`/api/rooms/${card.roomId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "@claude write a runner change" }),
      });
      expect(posted.status).toBe(201);

      const failure = await waitFor(async () => {
        const messages = await json<Array<{ body: string; authorType: string }>>(
          await created.app.request(`/api/rooms/${card.roomId}/messages`),
        );
        return messages.find((message) => message.authorType === "system" && /does not exist|outside|cannot use/i.test(message.body)) ?? null;
      }, 8000);
      expect(failure.body).not.toContain("runner-cli:");
    } finally {
      process.env.PATH = previousPath;
      connectionCloseAll();
      await server.close();
    }
  });

  it("picks up a newly allowed folder without restarting the runner", async () => {
    const created = app();
    const server = await listen(created);
    const configDir = await mkdtemp(path.join(tmpdir(), "viocode-runner-reload-"));
    tempDirs.push(configDir);
    const first = await initRepo();
    const second = await initRepo();
    await writeFile(path.join(configDir, "config.json"), JSON.stringify({ server: `http://127.0.0.1:${server.port}`, allow: [first] }));
    try {
      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${server.port}`,
        name: "reload-runner",
        allowedFolders: [first],
        configDir,
        heartbeatMs: 150,
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      await waitFor(async () => {
        const rows = await json<Array<{ allowedFolders: string[] }>>(await created.app.request("/api/runners"));
        return rows[0]?.allowedFolders.includes(first) ? rows[0] : null;
      });
      await writeFile(path.join(configDir, "config.json"), JSON.stringify({ server: `http://127.0.0.1:${server.port}`, allow: [first, second] }));
      const updated = await waitFor(async () => {
        const rows = await json<Array<{ allowedFolders: string[] }>>(await created.app.request("/api/runners"));
        return rows[0]?.allowedFolders.includes(second) ? rows[0] : null;
      });
      expect(updated.allowedFolders).toEqual(expect.arrayContaining([first, second]));
    } finally {
      connectionCloseAll();
      await server.close();
    }
  });

  it("saves a runner folder that does not exist on the control plane host", async () => {
    const created = app();
    const server = await listen(created);
    const hostRepo = await initRepo();
    try {
      const project = await json<{ id: string }>(
        await created.app.request("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Remote Attach" }),
        }),
      );
      const missing = await created.app.request(`/api/projects/${project.id}/attach-repo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repoPath: "/Users/george/viocode-host-repo" }),
      });
      expect(missing.status).toBe(400);

      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${server.port}`,
        name: "mac-runner",
        allowedFolders: [hostRepo],
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      await waitFor(async () => {
        const rows = await json<Array<{ protocolVersion?: number }>>(await created.app.request("/api/runners"));
        return rows[0]?.protocolVersion === 5 ? rows[0] : null;
      });

      const attached = await created.app.request(`/api/projects/${project.id}/attach-repo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repoPath: hostRepo }),
      });
      expect(attached.status).toBe(200);
      const updated = await json<{ repoRoot: string | null; localPath?: string | null }>(attached);
      expect(updated.localPath ?? updated.repoRoot).toBe(hostRepo);
    } finally {
      connectionCloseAll();
      await server.close();
    }
  });
});
