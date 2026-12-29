import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { BitbucketCloudProvider, BitbucketServerProvider, GithubProvider, JiraIssueTracker } from "@viocode/core";
import { createApp, type ViocodeApp } from "../src/app.js";
import { loadSecretBox } from "../src/crypto.js";

const exec = promisify(execFile);
const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];
const servers: Array<{ close: () => Promise<void> }> = [];

function app(options: { authMode?: "local" | "required"; fetchImpl?: typeof fetch; materializeWorktrees?: boolean; repoRoot?: string } = {}): ViocodeApp {
  const created = createApp({
    repoRoot: options.repoRoot ?? repoRoot,
    syncAgents: true,
    streamDelayMs: 0,
    webRoot: null,
    materializeWorktrees: options.materializeWorktrees ?? false,
    secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "test-secret-key" }),
    authMode: options.authMode ?? "local",
    fetchImpl: options.fetchImpl,
  });
  apps.push(created);
  return created;
}

afterEach(async () => {
  for (const created of apps) created.close();
  apps.length = 0;
  for (const server of servers) await server.close();
  servers.length = 0;
});

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function listen(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<string> {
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
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  });
  return `http://127.0.0.1:${port}`;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

describe("GitHub and Bitbucket providers against mock HTTP", () => {
  it("creates, updates, and syncs a GitHub pull request", async () => {
    const pulls: Array<{ number: number; title: string }> = [];
    const base = await listen((req, res, body) => {
      const url = req.url ?? "";
      if (req.method === "POST" && url.endsWith("/pulls")) {
        const parsed = JSON.parse(body) as { title: string; head: string; base: string };
        pulls.push({ number: 11, title: parsed.title });
        send(res, 201, {
          number: 11,
          title: parsed.title,
          html_url: "https://github.com/acme/app/pull/11",
          state: "open",
          merged_at: null,
          head: { ref: parsed.head, sha: "abc" },
          base: { ref: parsed.base },
        });
        return;
      }
      if (req.method === "PATCH" && url.endsWith("/pulls/11")) {
        send(res, 200, {
          number: 11,
          title: "Updated",
          html_url: "https://github.com/acme/app/pull/11",
          state: "open",
          merged_at: null,
          head: { ref: "viocode/card-1", sha: "abc" },
          base: { ref: "main" },
        });
        return;
      }
      if (url.includes("/pulls/11/comments")) {
        send(res, 200, [{ id: 5, body: "Looks good", path: "src/app.ts", line: 4, user: { login: "ada" }, created_at: "2026-01-01T00:00:00Z" }]);
        return;
      }
      if (url.includes("/issues/11/comments")) {
        send(res, 200, []);
        return;
      }
      if (url.endsWith("/pulls/11")) {
        send(res, 200, {
          number: 11,
          title: "Updated",
          html_url: "https://github.com/acme/app/pull/11",
          state: "open",
          merged_at: null,
          head: { ref: "viocode/card-1", sha: "abc" },
          base: { ref: "main" },
        });
        return;
      }
      send(res, 404, { message: "missing" });
    });
    const provider = new GithubProvider({ owner: "acme", repo: "app", token: "gh", apiBaseUrl: base });
    const created = await provider.createPullRequest({
      title: "Card work",
      body: "Ready",
      sourceBranch: "viocode/card-1",
      targetBranch: "main",
    });
    expect(created.number).toBe(11);
    const updated = await provider.updatePullRequest(11, { title: "Updated" });
    expect(updated.title).toBe("Updated");
    const comments = await provider.listReviewComments(11);
    expect(comments[0]?.body).toBe("Looks good");
  });

  it("creates a Bitbucket Cloud pull request and surfaces HTTP errors", async () => {
    const base = await listen((req, res) => {
      if (req.method === "POST" && (req.url ?? "").endsWith("/pullrequests")) {
        send(res, 201, {
          id: 4,
          title: "Cloud PR",
          state: "OPEN",
          links: { html: { href: "https://bitbucket.org/acme/app/pull-requests/4" } },
          source: { branch: { name: "viocode/card-2" } },
          destination: { branch: { name: "main" } },
        });
        return;
      }
      send(res, 401, { error: "nope" });
    });
    const provider = new BitbucketCloudProvider({
      workspace: "acme",
      repo: "app",
      token: "bb",
      apiBaseUrl: `${base}/2.0`,
    });
    const created = await provider.createPullRequest({
      title: "Cloud PR",
      body: "Ready",
      sourceBranch: "viocode/card-2",
      targetBranch: "main",
    });
    expect(created.number).toBe(4);
    await expect(provider.getPullRequest(9)).rejects.toThrow(/Bitbucket request failed/);
  });

  it("creates and updates a Bitbucket Server pull request", async () => {
    const base = await listen((req, res, body) => {
      const url = req.url ?? "";
      if (req.method === "POST" && url.endsWith("/pull-requests")) {
        send(res, 201, {
          id: 8,
          title: "Server PR",
          description: "Ready",
          state: "OPEN",
          version: 0,
          fromRef: { displayId: "viocode/card-3", latestCommit: "def" },
          toRef: { displayId: "main" },
          links: { self: [{ href: `${base}/pr/8` }] },
        });
        return;
      }
      if (req.method === "PUT" && url.endsWith("/pull-requests/8")) {
        const parsed = JSON.parse(body) as { title: string };
        send(res, 200, {
          id: 8,
          title: parsed.title,
          description: "Ready",
          state: "OPEN",
          version: 1,
          fromRef: { displayId: "viocode/card-3", latestCommit: "def" },
          toRef: { displayId: "main" },
        });
        return;
      }
      if (url.endsWith("/pull-requests/8")) {
        send(res, 200, {
          id: 8,
          title: "Server PR",
          description: "Ready",
          state: "OPEN",
          version: 0,
          fromRef: { displayId: "viocode/card-3", latestCommit: "def" },
          toRef: { displayId: "main" },
        });
        return;
      }
      send(res, 404, {});
    });
    const provider = new BitbucketServerProvider({
      baseUrl: base,
      projectKey: "APP",
      repo: "core",
      token: "srv",
    });
    const created = await provider.createPullRequest({
      title: "Server PR",
      body: "Ready",
      sourceBranch: "viocode/card-3",
      targetBranch: "main",
    });
    expect(created.number).toBe(8);
    const updated = await provider.updatePullRequest(8, { title: "Server updated" });
    expect(updated.title).toBe("Server updated");
  });
});

describe("Jira adapter against a mock HTTP server", () => {
  it("pulls issues and stays idempotent across repeated sync", async () => {
    const base = await listen((req, res) => {
      if (req.method === "POST" && (req.url ?? "").includes("/search")) {
        send(res, 200, {
          issues: [
            {
              id: "100",
              key: "APP-1",
              fields: { summary: "Synced card", description: "From Jira", status: { name: "In Progress" } },
            },
          ],
        });
        return;
      }
      if ((req.url ?? "").includes("/transitions") && req.method === "GET") {
        send(res, 200, { transitions: [{ id: "21", name: "Review", to: { name: "In Review" } }] });
        return;
      }
      if ((req.url ?? "").includes("/transitions") && req.method === "POST") {
        send(res, 204, {});
        return;
      }
      send(res, 404, {});
    });
    const { app: api } = app();
    const project = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Jira Board", issueTracker: "jira" }),
      }),
    );
    await api.request(`/api/projects/${project.id}/jira`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        baseUrl: base,
        authMode: "basic",
        email: "ada@acme.dev",
        token: "jira-token",
        projectKey: "APP",
        syncDirection: "bidirectional",
      }),
    });
    const first = await json<{ created: number }>(await api.request(`/api/projects/${project.id}/sync`, { method: "POST" }));
    expect(first.created).toBe(1);
    const second = await json<{ created: number; updated: number }>(await api.request(`/api/projects/${project.id}/sync`, { method: "POST" }));
    expect(second.created).toBe(0);
    const board = await json<{ columns: Array<{ cards: Array<{ externalKey: string | null; roomId: string }> }> }>(
      await api.request(`/api/projects/${project.id}/board`),
    );
    const cards = board.columns.flatMap((column) => column.cards);
    expect(cards.filter((card) => card.externalKey === "APP-1")).toHaveLength(1);
    expect(cards[0]?.roomId).toBeTruthy();
  });

  it("uses Jira Server bearer auth on REST v2", async () => {
    let authorization = "";
    let url = "";
    const fetchImpl: typeof fetch = async (input, init) => {
      url = String(input);
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(JSON.stringify({ issues: [] }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const tracker = new JiraIssueTracker(
      {
        baseUrl: "https://jira.example",
        apiToken: "pat",
        projectKey: "APP",
        authMode: "bearer",
        apiVersion: "2",
      },
      fetchImpl,
    );
    await tracker.list();
    expect(url).toBe("https://jira.example/rest/api/2/search");
    expect(authorization).toBe("Bearer pat");
  });
});

describe("approval gated push and pull request", () => {
  it("blocks push until approval, then records a guardrail event", async () => {
    const remote = await mkdtemp(path.join(tmpdir(), "viocode-remote-"));
    const checkout = await mkdtemp(path.join(tmpdir(), "viocode-src-"));
    await exec("git", ["init", "--bare"], { cwd: remote });
    await exec("git", ["init"], { cwd: checkout });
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

    const mockApi = await listen((req, res, body) => {
      if (req.method === "POST" && (req.url ?? "").includes("/pulls") && !(req.url ?? "").includes("/pulls/")) {
        const parsed = JSON.parse(body) as { title: string; head: string };
        send(res, 201, {
          number: 3,
          title: parsed.title,
          html_url: "https://github.com/acme/app/pull/3",
          state: "open",
          merged_at: null,
          head: { ref: parsed.head, sha: "abc" },
          base: { ref: "main" },
        });
        return;
      }
      if ((req.url ?? "").includes("/pulls?")) {
        send(res, 200, []);
        return;
      }
      send(res, 404, {});
    });

    const created = app({ materializeWorktrees: true, repoRoot: checkout });
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Factory", repoRoot: checkout, gitProvider: "github", gitRemote: remote }),
      }),
    );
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
    const card = await json<{ id: string; branchName: string; worktreePath: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Ship it" }),
      }),
    );
    const worktree = path.join(checkout, card.worktreePath);
    await created.worktrees.ensureWorktree(checkout, {
      ...(await created.store.getCard(card.id))!,
    });
    await writeFile(path.join(worktree, "src-change.txt"), "change\n");
    await created.store.createApproval({
      projectId: project.id,
      cardId: card.id,
      roomId: (await created.store.getCard(card.id))!.roomId,
      detail: "Ready",
    });
    const run = await created.store.createAgentRun({
      roomId: (await created.store.getCard(card.id))!.roomId,
      cardId: card.id,
      adapterId: "mock",
      prompt: "work",
    });
    await created.store.addGuardrailEvent({
      agentRunId: run.id,
      cardId: card.id,
      kind: "approval_required",
      decision: "hold",
      subject: "push",
      detail: "push requires human approval.",
    });
    await created.store.updateAgentRun(run.id, { status: "awaiting_approval", output: "ready" });
    await created.store.setCardReviewReady(card.id, true);

    const blocked = await created.app.request(`/api/cards/${card.id}/approval/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(blocked.status).toBe(200);
    const updated = await json<{ pullRequestNumber: number | null; pullRequestUrl: string | null }>(
      await created.app.request(`/api/cards/${card.id}`),
    );
    expect(updated.pullRequestNumber).toBe(3);
    const review = await json<{ guardrails: { events: Array<{ kind: string }> } }>(
      await created.app.request(`/api/cards/${card.id}/review`),
    );
    expect(review.guardrails.events.some((event) => event.kind === "approval_granted")).toBe(true);

    await rm(remote, { recursive: true, force: true });
    await rm(checkout, { recursive: true, force: true });
  });

  it("refuses approve when a gate is required and nothing is pending", async () => {
    const created = app();
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Gate" }),
      }),
    );
    const card = await json<{ id: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Hold" }),
      }),
    );
    const response = await created.app.request(`/api/cards/${card.id}/approval/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(409);
  });
});

describe("auth", () => {
  it("registers, logs in, sets a cookie, and issues a bearer token", async () => {
    const { app: api } = app({ authMode: "required" });
    const registered = await api.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@acme.dev", password: "password1", displayName: "Ada" }),
    });
    expect(registered.status).toBe(201);
    const cookie = registered.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("viocode_session=");
    const me = await json<{ user: { email: string } }>(
      await api.request("/api/auth/me", { headers: { cookie } }),
    );
    expect(me.user.email).toBe("ada@acme.dev");

    const login = await api.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@acme.dev", password: "password1" }),
    });
    expect(login.status).toBe(200);
    const tokenResponse = await api.request("/api/auth/tokens", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: login.headers.get("set-cookie") ?? cookie },
      body: JSON.stringify({}),
    });
    expect(tokenResponse.status).toBe(201);
    const token = await json<{ token: string }>(tokenResponse);
    const bearerMe = await api.request("/api/auth/me", { headers: { authorization: `Bearer ${token.token}` } });
    expect(bearerMe.status).toBe(200);
  });

  it("protects API routes when auth mode is required", async () => {
    const { app: api } = app({ authMode: "required" });
    const denied = await api.request("/api/projects");
    expect(denied.status).toBe(401);
    const health = await api.request("/api/health");
    expect(health.status).toBe(200);
  });

  it("auto authenticates the local owner in local mode", async () => {
    const { app: api } = app({ authMode: "local" });
    const me = await json<{ user: { id: string }; authMode: string }>(await api.request("/api/auth/me"));
    expect(me.user.id).toBe("local");
    expect(me.authMode).toBe("local");
    const projects = await api.request("/api/projects");
    expect(projects.status).toBe(200);
  });
});
