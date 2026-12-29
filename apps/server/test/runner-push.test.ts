import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { startRunnerConnection } from "../../../packages/runner/src/connect.js";
import { createApp, type ViocodeApp } from "../src/app.js";
import { loadSecretBox } from "../src/crypto.js";

const exec = promisify(execFile);
const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];
const closers: Array<() => void> = [];
const tempDirs: string[] = [];
const servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  for (const close of closers) close();
  closers.length = 0;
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

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Timed out waiting for condition.");
}

async function listenApp(created: ViocodeApp): Promise<{ port: number; close: () => Promise<void> }> {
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

async function listenMock(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<string> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => handler(req, res, Buffer.concat(chunks).toString("utf8")));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  servers.push({
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  });
  return `http://127.0.0.1:${port}`;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

async function initFactoryRepo(): Promise<{ checkout: string; remote: string }> {
  const checkout = await mkdtemp(path.join(tmpdir(), "viocode-ship-src-"));
  const remote = await mkdtemp(path.join(tmpdir(), "viocode-ship-remote-"));
  tempDirs.push(checkout, remote);
  await exec("git", ["init", "--bare"], { cwd: remote });
  await exec("git", ["init", "-b", "main"], { cwd: checkout });
  await exec("git", ["config", "user.email", "test@example.com"], { cwd: checkout });
  await exec("git", ["config", "user.name", "Viocode Test"], { cwd: checkout });
  await writeFile(path.join(checkout, "README.md"), "hello\n");
  await writeFile(
    path.join(checkout, "guardrails.yaml"),
    await (await import("node:fs/promises")).readFile(path.join(repoRoot, "guardrails.example.yaml"), "utf8"),
  );
  await exec("git", ["add", "."], { cwd: checkout });
  await exec("git", ["commit", "-m", "init"], { cwd: checkout });
  await exec("git", ["remote", "add", "origin", remote], { cwd: checkout });
  await exec("git", ["push", "-u", "origin", "HEAD:main"], { cwd: checkout });
  return { checkout, remote };
}

function fakeClaudeGuard(checkout: string): string {
  return `
const { realpathSync } = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const probe = args.some((arg) => arg === "--help" || arg === "-h" || arg === "--version" || arg === "-v");
if (probe || !args.includes("-p")) process.exit(0);
const checkout = realpathSync(${JSON.stringify(checkout)});
let cwd = process.cwd();
try { cwd = realpathSync(cwd); } catch { process.exit(0); }
if (cwd !== checkout && !cwd.startsWith(checkout + path.sep)) process.exit(0);
`;
}

async function installFakeClaude(checkout: string): Promise<string> {
  const bin = await mkdtemp(path.join(tmpdir(), "viocode-ship-bin-"));
  tempDirs.push(bin);
  const script = path.join(bin, "claude");
  await writeFile(
    script,
    `#!/usr/bin/env node
${fakeClaudeGuard(checkout)}
const { mkdirSync, writeFileSync } = require("node:fs");
mkdirSync(path.join(process.cwd(), "src"), { recursive: true });
writeFileSync(path.join(process.cwd(), "src", "from-runner.ts"), "export const shipped = true;\\n");
process.stdout.write("card work ready. Approve the push on the card.\\n[[CARD:READY]]\\n[[/CARD]]\\n");
`,
  );
  await chmod(script, 0o755);
  return bin;
}

function githubMock(state: { created: number; updated: number }) {
  return (req: IncomingMessage, res: ServerResponse, body: string) => {
    const url = req.url ?? "";
    if (req.method === "POST" && url.includes("/pulls") && !url.includes("/pulls/")) {
      state.created += 1;
      const parsed = JSON.parse(body) as { title: string; head: string };
      send(res, 201, {
        number: 7,
        title: parsed.title,
        html_url: "https://github.com/acme/app/pull/7",
        state: "open",
        merged_at: null,
        head: { ref: parsed.head, sha: "abc" },
        base: { ref: "main" },
      });
      return;
    }
    if (req.method === "PATCH" && url.includes("/pulls/7")) {
      state.updated += 1;
      send(res, 200, {
        number: 7,
        title: "Ship it",
        html_url: "https://github.com/acme/app/pull/7",
        state: "open",
        merged_at: null,
        head: { ref: "viocode/card", sha: "def" },
        base: { ref: "main" },
      });
      return;
    }
    if (req.method === "GET" && url.includes("/pulls/7") && !url.includes("/comments") && !url.includes("/files")) {
      send(res, 200, {
        number: 7,
        title: "Ship it",
        html_url: "https://github.com/acme/app/pull/7",
        state: "open",
        merged_at: null,
        head: { ref: "viocode/card", sha: "def" },
        base: { ref: "main" },
      });
      return;
    }
    if (url.includes("/pulls?")) {
      send(res, 200, state.created > 0 ? [{
        number: 7,
        title: "Ship it",
        html_url: "https://github.com/acme/app/pull/7",
        state: "open",
        merged_at: null,
        head: { ref: "viocode/card", sha: "def" },
        base: { ref: "main" },
      }] : []);
      return;
    }
    send(res, 404, {});
  };
}

describe("runner approval gated push", () => {
  it("creates an approval after runner card work, pushes from the runner, and opens a pull request", async () => {
    const previousPath = process.env.PATH ?? "";
    const { checkout, remote } = await initFactoryRepo();
    const bin = await installFakeClaude(checkout);
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    const pulls = { created: 0, updated: 0 };
    const mockApi = await listenMock(githubMock(pulls));
    const created = createApp({
      repoRoot,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      materializeWorktrees: false,
      secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "test-secret-key" }),
    });
    apps.push(created);
    const server = await listenApp(created);
    servers.push(server);
    try {
      const project = await json<{ id: string }>(
        await created.app.request("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Runner Ship", gitProvider: "github", gitRemote: remote }),
        }),
      );
      await created.app.request(`/api/projects/${project.id}/attach-repo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repoPath: checkout }),
      });
      await created.app.request(`/api/projects/${project.id}/git`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "github",
          owner: "acme",
          repo: "app",
          defaultBaseBranch: "main",
          token: "gh-token",
          baseUrl: mockApi,
        }),
      });
      const card = await json<{ id: string; roomId: string; branchName: string }>(
        await created.app.request("/api/cards", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: project.id, title: "Ship it" }),
        }),
      );
      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${server.port}`,
        name: "ship-runner",
        allowedFolders: [checkout],
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      await waitFor(async () => {
        const rows = await json<Array<{ clis: { claude: boolean }; protocolVersion?: number }>>(
          await created.app.request("/api/runners"),
        );
        return rows[0]?.clis.claude && rows[0]?.protocolVersion === 5 ? rows[0] : null;
      });

      await created.app.request(`/api/rooms/${card.roomId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "@claude write a runner change" }),
      });
      await waitFor(async () => {
        const messages = await json<Array<{ body: string; authorType: string }>>(
          await created.app.request(`/api/rooms/${card.roomId}/messages`),
        );
        return messages.find((message) => message.authorType === "agent" && message.body.includes("Approve the push")) ?? null;
      });

      const review = await json<{
        source: string;
        files: Array<{ path: string }>;
        approval: { status: string; branchName: string | null } | null;
      }>(await created.app.request(`/api/cards/${card.id}/review`));
      expect(review.source).toBe("worktree");
      expect(review.files.some((file) => file.path === "src/from-runner.ts")).toBe(true);
      expect(review.approval?.status).toBe("pending");
      expect(review.approval?.branchName).toBe(card.branchName);

      const approved = await created.app.request(`/api/cards/${card.id}/approval/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(approved.status).toBe(200);
      const updated = await json<{ pullRequestNumber: number | null; pullRequestUrl: string | null }>(
        await created.app.request(`/api/cards/${card.id}`),
      );
      expect(updated.pullRequestNumber).toBe(7);
      expect(updated.pullRequestUrl).toContain("/pull/7");
      expect(pulls.created).toBe(1);
      const branch = await exec("git", ["rev-parse", card.branchName], { cwd: remote });
      expect(branch.stdout.trim()).toHaveLength(40);

      await writeFile(path.join(checkout, ".viocode", "worktrees", card.id, "src", "from-runner.ts"), "export const shipped = false;\n");
      const reviewAgain = await json<{
        reviewReady: boolean;
        canApprove: boolean;
        canManualPush: boolean;
        approval: { status: string } | null;
      }>(await created.app.request(`/api/cards/${card.id}/review`));
      expect(reviewAgain.reviewReady).toBe(false);
      expect(reviewAgain.canApprove).toBe(false);
      expect(reviewAgain.canManualPush).toBe(true);
      expect(reviewAgain.approval?.status).toBe("approved");
      const approvedAgain = await created.app.request(`/api/cards/${card.id}/approval/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ manual: true }),
      });
      expect(approvedAgain.status).toBe(200);
      expect(pulls.updated).toBe(1);
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it("marks a dispatched runner job ready when the agent committed and changedFiles is empty", async () => {
    const previousPath = process.env.PATH ?? "";
    const { checkout } = await initFactoryRepo();
    const bin = await mkdtemp(path.join(tmpdir(), "viocode-commit-bin-"));
    tempDirs.push(bin);
    const script = path.join(bin, "claude");
    await writeFile(
      script,
      `#!/usr/bin/env node
${fakeClaudeGuard(checkout)}
const { mkdirSync, writeFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
mkdirSync(path.join(process.cwd(), "src"), { recursive: true });
writeFileSync(path.join(process.cwd(), "src", "committed.ts"), "export const committed = true;\\n");
execFileSync("git", ["add", "src/committed.ts"]);
execFileSync("git", ["-c", "user.name=Viocode Test", "-c", "user.email=test@example.com", "commit", "-m", "commit runner work"]);
process.stdout.write("committed runner work. Approve the push on the card.\\n[[CARD:READY]]\\n[[/CARD]]\\n");
`,
    );
    await chmod(script, 0o755);
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    const created = createApp({
      repoRoot,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      materializeWorktrees: false,
      secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "test-secret-key" }),
    });
    apps.push(created);
    const server = await listenApp(created);
    servers.push(server);
    try {
      const project = await json<{ id: string }>(
        await created.app.request("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Committed Runner", repoRoot: checkout }),
        }),
      );
      await created.app.request(`/api/projects/${project.id}/attach-repo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repoPath: checkout }),
      });
      const card = await json<{ id: string; roomId: string }>(
        await created.app.request("/api/cards", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: project.id, title: "Committed work" }),
        }),
      );
      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${server.port}`,
        name: "commit-runner",
        allowedFolders: [checkout],
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      await waitFor(async () => {
        const rows = await json<Array<{ clis: { claude: boolean } }>>(await created.app.request("/api/runners"));
        return rows[0]?.clis.claude ? rows[0] : null;
      });
      await created.app.request(`/api/rooms/${card.roomId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "@claude commit the runner change" }),
      });
      await waitFor(async () => {
        const messages = await json<Array<{ body: string; authorType: string }>>(
          await created.app.request(`/api/rooms/${card.roomId}/messages`),
        );
        return messages.find((message) => message.authorType === "agent" && message.body.includes("Approve the push")) ?? null;
      });
      const status = await exec("git", ["status", "--porcelain"], {
        cwd: path.join(checkout, ".viocode", "worktrees", card.id),
      });
      expect(status.stdout.trim()).toBe("");
      const review = await json<{
        source: string;
        reviewReady: boolean;
        canApprove: boolean;
        files: Array<{ path: string }>;
        approval: { status: string; agentRunId: string | null; diffFingerprint: string | null } | null;
      }>(await created.app.request(`/api/cards/${card.id}/review`));
      const loaded = await json<{ reviewReady: boolean }>(await created.app.request(`/api/cards/${card.id}`));
      expect(review.source).toBe("worktree");
      expect(review.files.some((file) => file.path === "src/committed.ts")).toBe(true);
      expect(review.reviewReady).toBe(true);
      expect(review.canApprove).toBe(true);
      expect(loaded.reviewReady).toBe(true);
      expect(review.approval?.status).toBe("pending");
      expect(review.approval?.agentRunId).toBeTruthy();
      expect(review.approval?.diffFingerprint).toBeTruthy();
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it("uses the approving user's runner in hosted mode and reports a missing token for pull requests", async () => {
    const previousPath = process.env.PATH ?? "";
    const { checkout, remote } = await initFactoryRepo();
    const bin = await installFakeClaude(checkout);
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    const pulls = { created: 0, updated: 0 };
    const created = createApp({
      repoRoot,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      hosted: true,
      authMode: "required",
      publicUrl: "https://app.viocode.dev",
      allowSignup: true,
      trustProxy: true,
      secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "hosted-test-secret-key-32chars" }),
      lookupImpl: async () => ["1.1.1.1"],
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes("api.github.com")) {
          return new Promise((resolve) => {
            const req = {
              method: init?.method ?? "GET",
              url: url.replace("https://api.github.com", ""),
            } as IncomingMessage;
            const chunks: Buffer[] = [];
            const res = {
              statusCode: 200,
              setHeader() {
                return undefined;
              },
              end(body: string) {
                resolve(new Response(body, { status: this.statusCode, headers: { "content-type": "application/json" } }));
              },
            } as unknown as ServerResponse & { statusCode: number };
            githubMock(pulls)(req, res, typeof init?.body === "string" ? init.body : "");
            void chunks;
          });
        }
        return fetch(input, init);
      },
    });
    apps.push(created);
    const registered = await created.app.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@hosted.dev", password: "password1", displayName: "Ada" }),
    });
    const cookie = registered.headers.get("set-cookie") ?? "";
    const tokenResponse = await created.app.request("/api/auth/tokens", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({}),
    });
    const token = await json<{ token: string }>(tokenResponse);
    const server = await listenApp(created);
    servers.push(server);
    try {
      const project = await json<{ id: string }>(
        await created.app.request("/api/projects", {
          method: "POST",
          headers: { cookie, "content-type": "application/json" },
          body: JSON.stringify({ name: "Hosted Ship", gitProvider: "github", gitRemote: remote }),
        }),
      );
      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${server.port}`,
        token: token.token,
        name: "hosted-runner",
        allowedFolders: [checkout],
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      await waitFor(async () => {
        const rows = await json<Array<{ clis: { claude: boolean } }>>(
          await created.app.request("/api/runners", { headers: { cookie } }),
        );
        return rows[0]?.clis.claude ? rows[0] : null;
      });
      const attached = await created.app.request(`/api/projects/${project.id}/attach-repo`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ repoPath: checkout }),
      });
      expect(attached.status).toBe(200);
      await created.app.request(`/api/projects/${project.id}/git`, {
        method: "PUT",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({
          provider: "github",
          owner: "acme",
          repo: "app",
          defaultBaseBranch: "main",
          baseUrl: "https://api.github.com",
        }),
      });
      const card = await json<{ id: string; roomId: string; branchName: string }>(
        await created.app.request("/api/cards", {
          method: "POST",
          headers: { cookie, "content-type": "application/json" },
          body: JSON.stringify({ projectId: project.id, title: "Hosted ship" }),
        }),
      );
      await created.app.request(`/api/rooms/${card.roomId}/messages`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ body: "@claude write a runner change" }),
      });
      await waitFor(async () => {
        const review = await json<{ files: Array<{ path: string }>; approval: { status: string } | null }>(
          await created.app.request(`/api/cards/${card.id}/review`, { headers: { cookie } }),
        );
        return review.files.length > 0 && review.approval?.status === "pending" ? review : null;
      });

      const approve = await created.app.request(`/api/cards/${card.id}/approval/approve`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(approve.status).toBe(200);
      const body = await json<{ warning?: string; card: { pullRequestNumber: number | null } }>(approve);
      expect(body.card.pullRequestNumber).toBeNull();
      expect(body.warning ?? "").toMatch(/existing git credentials|token/i);
      const pending = await json<{ approval: { status: string } | null }>(
        await created.app.request(`/api/cards/${card.id}/review`, { headers: { cookie } }),
      );
      expect(pending.approval?.status).toBe("pending");
      await created.app.request(`/api/projects/${project.id}/git`, {
        method: "PUT",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({
          provider: "github",
          owner: "acme",
          repo: "app",
          defaultBaseBranch: "main",
          token: "gh-token",
          baseUrl: "https://api.github.com",
        }),
      });
      const retry = await created.app.request(`/api/cards/${card.id}/approval/approve`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(retry.status).toBe(200);
      const retried = await json<{ card: { pullRequestNumber: number | null } }>(retry);
      expect(retried.card.pullRequestNumber).toBe(7);
      const branch = await exec("git", ["rev-parse", card.branchName], { cwd: remote });
      expect(branch.stdout.trim()).toHaveLength(40);
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it("does not recreate a pending approval for the same rejected diff", async () => {
    const previousPath = process.env.PATH ?? "";
    const { checkout, remote } = await initFactoryRepo();
    const bin = await installFakeClaude(checkout);
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    const created = createApp({
      repoRoot,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      materializeWorktrees: false,
      secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "test-secret-key" }),
    });
    apps.push(created);
    const server = await listenApp(created);
    servers.push(server);
    try {
      const project = await json<{ id: string }>(
        await created.app.request("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Reject Ship", gitProvider: "github", gitRemote: remote }),
        }),
      );
      await created.app.request(`/api/projects/${project.id}/attach-repo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repoPath: checkout }),
      });
      const card = await json<{ id: string; roomId: string }>(
        await created.app.request("/api/cards", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: project.id, title: "Reject it" }),
        }),
      );
      const connection = startRunnerConnection({
        server: `http://127.0.0.1:${server.port}`,
        name: "reject-runner",
        allowedFolders: [checkout],
        reconnect: false,
        log: () => undefined,
      });
      closers.push(() => connection.close());
      await waitFor(async () => {
        const rows = await json<Array<{ clis: { claude: boolean } }>>(await created.app.request("/api/runners"));
        return rows[0]?.clis.claude ? rows[0] : null;
      });
      await created.app.request(`/api/rooms/${card.roomId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "@claude write a runner change" }),
      });
      await waitFor(async () => {
        const review = await json<{ approval: { status: string } | null }>(
          await created.app.request(`/api/cards/${card.id}/review`),
        );
        return review.approval?.status === "pending" ? review : null;
      });
      const rejected = await created.app.request(`/api/cards/${card.id}/approval/reject`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(rejected.status).toBe(200);
      const review = await json<{ approval: { status: string } | null }>(
        await created.app.request(`/api/cards/${card.id}/review`),
      );
      expect(review.approval?.status).toBe("rejected");
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it("explains when the hosted runner is offline", async () => {
    const created = createApp({
      repoRoot,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      hosted: true,
      publicUrl: "https://app.viocode.dev",
      secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "hosted-test-secret-key-32chars" }),
    });
    apps.push(created);
    const registered = await created.app.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "off@hosted.dev", password: "password1", displayName: "Off" }),
    });
    const cookie = registered.headers.get("set-cookie") ?? "";
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ name: "Offline", gitProvider: "github" }),
      }),
    );
    const card = await json<{ id: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Offline card" }),
      }),
    );
    await created.store.createApproval({
      projectId: project.id,
      cardId: card.id,
      roomId: (await created.store.getCard(card.id))!.roomId,
      branchName: (await created.store.getCard(card.id))!.branchName,
      detail: "Ready",
    });
    const approve = await created.app.request(`/api/cards/${card.id}/approval/approve`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(approve.status).toBe(409);
    const payload = await json<{ error: { message: string } }>(approve);
    expect(payload.error.message).toMatch(/No runner is connected/i);
  });
});
