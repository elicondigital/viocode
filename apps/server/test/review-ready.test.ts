import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentAdapter } from "@viocode/core";
import { createApp, type ViocodeApp } from "../src/app.js";
import { createRegistry } from "../src/agents/registry.js";
import { CARD_DIRECTIVE_INSTRUCTIONS, parseReviewReady, stripCardDirectives, stripReviewReady } from "../src/card-directives.js";
import { loadSecretBox } from "../src/crypto.js";

const exec = promisify(execFile);
const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];
const tempDirs: string[] = [];
const servers: Array<{ close: () => Promise<void> }> = [];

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

async function initRepo(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "viocode-ready-"));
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

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 20000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Timed out waiting for condition.");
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

async function initShipRepo(): Promise<{ checkout: string; remote: string }> {
  const checkout = await initRepo();
  const remote = await mkdtemp(path.join(tmpdir(), "viocode-ready-remote-"));
  tempDirs.push(remote);
  await exec("git", ["init", "--bare"], { cwd: remote });
  await exec("git", ["remote", "add", "origin", remote], { cwd: checkout });
  await exec("git", ["push", "-u", "origin", "HEAD:main"], { cwd: checkout });
  return { checkout, remote };
}

function unfinishedAdapter(): AgentAdapter {
  return {
    id: "mock",
    label: "Mock",
    available: async () => true,
    async run(input) {
      if (input.cwd) {
        await mkdir(path.join(input.cwd, "src"), { recursive: true });
        await writeFile(path.join(input.cwd, "src", "partial.ts"), "export const partial = true;\n");
      }
      return { status: "succeeded", output: "Edited the worktree. More work remains." };
    },
  };
}

describe("card review readiness", () => {
  it("parses and strips the ready directive", () => {
    const body = "Done.\n[[CARD:READY]]\n[[/CARD]]\nPlease review.";
    expect(parseReviewReady(body)).toBe(true);
    expect(stripReviewReady(stripCardDirectives(body, []))).toBe("Done.\n\nPlease review.");
    expect(stripReviewReady(stripCardDirectives(body, []))).not.toContain("[[CARD:READY]]");
    expect(CARD_DIRECTIVE_INSTRUCTIONS).toContain("on your own initiative");
    expect(CARD_DIRECTIVE_INSTRUCTIONS).not.toContain("Use a card block only when asked to create or update a card.");
  });

  it("hides approval while a run is active and refuses push until the agent finishes", async () => {
    const root = await initRepo();
    const created = createApp({
      repoRoot: root,
      syncAgents: false,
      streamDelayMs: 25,
      webRoot: null,
      materializeWorktrees: true,
    });
    apps.push(created);
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Ready", repoRoot: root }),
      }),
    );
    const card = await json<{ id: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Hold approval" }),
      }),
    );
    const posted = await created.app.request(`/api/rooms/${card.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock change the worktree" }),
    });
    expect(posted.status).toBe(201);

    const during = await waitFor(async () => {
      const review = await json<{
        workInProgress: boolean;
        canApprove: boolean;
        files: Array<{ path: string }>;
        note: string;
      }>(await created.app.request(`/api/cards/${card.id}/review`));
      return review.workInProgress ? review : null;
    });
    expect(during.canApprove).toBe(false);
    expect(during.note).toMatch(/Work is in progress/);
    const blocked = await created.app.request(`/api/cards/${card.id}/approval/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(blocked.status).toBe(409);
    expect((await json<{ error: { message: string } }>(blocked)).error.message).toMatch(/still working/);

    const ready = await waitFor(async () => {
      const review = await json<{
        workInProgress: boolean;
        reviewReady: boolean;
        canApprove: boolean;
        approval: { status: string } | null;
      }>(await created.app.request(`/api/cards/${card.id}/review`));
      return !review.workInProgress && review.reviewReady ? review : null;
    });
    expect(ready.canApprove).toBe(true);
    expect(ready.approval?.status).toBe("pending");
    const messages = await json<Array<{ authorType: string; body: string }>>(
      await created.app.request(`/api/rooms/${card.roomId}/messages`),
    );
    expect(messages.some((message) => message.authorType === "agent" && message.body.includes("[[CARD:READY]]"))).toBe(false);
    const loaded = await json<{ reviewReady: boolean; liveHandle: string | null }>(
      await created.app.request(`/api/cards/${card.id}`),
    );
    expect(loaded.reviewReady).toBe(true);
    expect(loaded.liveHandle).toBeNull();
  });

  it("offers manual push when the agent finishes without marking ready", async () => {
    const root = await initRepo();
    const registry = createRegistry();
    registry.set("mock", unfinishedAdapter());
    const created = createApp({
      repoRoot: root,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      materializeWorktrees: true,
      registry,
    });
    apps.push(created);
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Manual", repoRoot: root }),
      }),
    );
    const card = await json<{ id: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Partial" }),
      }),
    );
    await created.app.request(`/api/rooms/${card.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock keep working" }),
    });
    const review = await json<{
      reviewReady: boolean;
      canApprove: boolean;
      canManualPush: boolean;
      approval: { status: string } | null;
      files: Array<{ path: string }>;
    }>(await created.app.request(`/api/cards/${card.id}/review`));
    expect(review.files.some((file) => file.path === "src/partial.ts")).toBe(true);
    expect(review.reviewReady).toBe(false);
    expect(review.canApprove).toBe(false);
    expect(review.canManualPush).toBe(true);
    expect(review.approval?.status ?? null).not.toBe("pending");
    const blocked = await created.app.request(`/api/cards/${card.id}/approval/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(blocked.status).toBe(409);
    expect((await json<{ error: { code: string } }>(blocked)).error.code).toBe("review_not_ready");
  });

  it("clears readiness when new work starts and keeps an existing pending approval until then", async () => {
    const root = await initRepo();
    const created = createApp({
      repoRoot: root,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      materializeWorktrees: true,
    });
    apps.push(created);
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Reset", repoRoot: root }),
      }),
    );
    const card = await json<{ id: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Reset ready" }),
      }),
    );
    await created.store.createApproval({
      projectId: project.id,
      cardId: card.id,
      roomId: card.roomId,
      detail: "Ready",
    });
    const pending = await json<{ canApprove: boolean; approval: { status: string } | null }>(
      await created.app.request(`/api/cards/${card.id}/review`),
    );
    expect(pending.approval?.status).toBe("pending");
    expect(pending.canApprove).toBe(true);

    await created.app.request(`/api/rooms/${card.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock change the worktree" }),
    });
    const after = await json<{ reviewReady: boolean; canApprove: boolean }>(
      await created.app.request(`/api/cards/${card.id}/review`),
    );
    expect(after.reviewReady).toBe(true);
    expect(after.canApprove).toBe(true);

    const again = createApp({
      repoRoot: root,
      syncAgents: false,
      streamDelayMs: 30,
      webRoot: null,
      materializeWorktrees: true,
    });
    apps.push(again);
    const projectAgain = await json<{ id: string }>(
      await again.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Again", repoRoot: root }),
      }),
    );
    const cardAgain = await json<{ id: string; roomId: string }>(
      await again.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: projectAgain.id, title: "Again" }),
      }),
    );
    await again.store.setCardReviewReady(cardAgain.id, true);
    await again.app.request(`/api/rooms/${cardAgain.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock change the worktree" }),
    });
    const cleared = await waitFor(async () => {
      const review = await json<{ workInProgress: boolean; reviewReady: boolean; canApprove: boolean }>(
        await again.app.request(`/api/cards/${cardAgain.id}/review`),
      );
      return review.workInProgress ? review : null;
    });
    expect(cleared.reviewReady).toBe(false);
    expect(cleared.canApprove).toBe(false);
    await waitFor(async () => {
      const review = await json<{ workInProgress: boolean }>(await again.app.request(`/api/cards/${cardAgain.id}/review`));
      return review.workInProgress ? null : review;
    });
  });

  it("clears readiness after reject and keeps Push manually available", async () => {
    const root = await initRepo();
    const created = createApp({
      repoRoot: root,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      materializeWorktrees: true,
    });
    apps.push(created);
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Reject ready", repoRoot: root }),
      }),
    );
    const card = await json<{ id: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Reject ready" }),
      }),
    );
    await created.app.request(`/api/rooms/${card.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock change the worktree" }),
    });
    const ready = await json<{ reviewReady: boolean; canApprove: boolean }>(
      await created.app.request(`/api/cards/${card.id}/review`),
    );
    expect(ready.reviewReady).toBe(true);
    expect(ready.canApprove).toBe(true);
    const board = await json<{ columns: Array<{ cards: Array<{ id: string; reviewReady?: boolean }> }> }>(
      await created.app.request(`/api/projects/${project.id}/board?limit=20`),
    );
    expect(board.columns.flatMap((column) => column.cards).find((item) => item.id === card.id)?.reviewReady).toBe(true);
    const rejected = await created.app.request(`/api/cards/${card.id}/approval/reject`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(rejected.status).toBe(200);
    const after = await json<{
      reviewReady: boolean;
      canApprove: boolean;
      canManualPush: boolean;
      approval: { status: string } | null;
    }>(await created.app.request(`/api/cards/${card.id}/review`));
    const loaded = await json<{ reviewReady: boolean }>(await created.app.request(`/api/cards/${card.id}`));
    expect(after.reviewReady).toBe(false);
    expect(after.canApprove).toBe(false);
    expect(after.canManualPush).toBe(true);
    expect(after.approval?.status).toBe("rejected");
    expect(loaded.reviewReady).toBe(false);
  });

  it("clears readiness after a successful push and pull request", async () => {
    const { checkout, remote } = await initShipRepo();
    const mockApi = await listenMock((req, res) => {
      if (req.method === "POST" && (req.url ?? "").includes("/pulls") && !(req.url ?? "").includes("/pulls/")) {
        res.statusCode = 201;
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            number: 9,
            title: "Ship ready",
            html_url: "https://github.com/acme/app/pull/9",
            state: "open",
            merged_at: null,
            head: { ref: "viocode/card", sha: "abc" },
            base: { ref: "main" },
          }),
        );
        return;
      }
      if ((req.url ?? "").includes("/pulls?")) {
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end("[]");
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
    const created = createApp({
      repoRoot: checkout,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      materializeWorktrees: true,
      secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "test-secret-key" }),
    });
    apps.push(created);
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Ship ready", repoRoot: checkout, gitProvider: "github", gitRemote: remote }),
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
    const card = await json<{ id: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Ship ready" }),
      }),
    );
    await created.app.request(`/api/rooms/${card.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock change the worktree" }),
    });
    const approved = await created.app.request(`/api/cards/${card.id}/approval/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(approved.status).toBe(200);
    const loaded = await json<{ reviewReady: boolean; pullRequestNumber: number | null }>(
      await created.app.request(`/api/cards/${card.id}`),
    );
    expect(loaded.pullRequestNumber).toBe(9);
    expect(loaded.reviewReady).toBe(false);
  });

  it("keeps readiness when the push fails", async () => {
    const root = await initRepo();
    const created = createApp({
      repoRoot: root,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      materializeWorktrees: true,
    });
    apps.push(created);
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Push fail", repoRoot: root }),
      }),
    );
    const card = await json<{ id: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Push fail" }),
      }),
    );
    await created.app.request(`/api/rooms/${card.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock change the worktree" }),
    });
    const approved = await created.app.request(`/api/cards/${card.id}/approval/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(approved.status).toBeGreaterThanOrEqual(400);
    const loaded = await json<{ reviewReady: boolean }>(await created.app.request(`/api/cards/${card.id}`));
    const review = await json<{ reviewReady: boolean; canApprove: boolean }>(
      await created.app.request(`/api/cards/${card.id}/review`),
    );
    expect(loaded.reviewReady).toBe(true);
    expect(review.reviewReady).toBe(true);
    expect(review.canApprove).toBe(true);
  });

  it("keeps the retry path when the push succeeds and the pull request does not open", async () => {
    const { checkout, remote } = await initShipRepo();
    const mockApi = await listenMock((_req, res) => {
      res.statusCode = 500;
      res.end("{}");
    });
    const created = createApp({
      repoRoot: checkout,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      materializeWorktrees: true,
      secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "test-secret-key" }),
    });
    apps.push(created);
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Retry PR", repoRoot: checkout, gitProvider: "github", gitRemote: remote }),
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
    const card = await json<{ id: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Retry PR" }),
      }),
    );
    await created.app.request(`/api/rooms/${card.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock change the worktree" }),
    });
    const approved = await created.app.request(`/api/cards/${card.id}/approval/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(approved.status).toBe(200);
    const body = await json<{ warning?: string; card: { pullRequestNumber: number | null; reviewReady: boolean } }>(approved);
    expect(body.card.pullRequestNumber).toBeNull();
    expect(body.warning ?? "").toMatch(/pull request/i);
    expect(body.card.reviewReady).toBe(true);
    const review = await json<{ canApprove: boolean; approval: { status: string } | null }>(
      await created.app.request(`/api/cards/${card.id}/review`),
    );
    expect(review.canApprove).toBe(true);
    expect(review.approval?.status).toBe("pending");
  });

  it("does not mark ready when there is no diff or approval is not required", async () => {
    const root = await initRepo();
    const registry = createRegistry();
    registry.set("mock", {
      id: "mock",
      label: "Mock",
      available: async () => true,
      async run() {
        return { status: "succeeded", output: "Nothing changed.\n[[CARD:READY]]\n[[/CARD]]" };
      },
    });
    const created = createApp({
      repoRoot: root,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      materializeWorktrees: true,
      registry,
    });
    apps.push(created);
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "No diff", repoRoot: root }),
      }),
    );
    const card = await json<{ id: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "No diff" }),
      }),
    );
    await created.app.request(`/api/rooms/${card.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock finish without edits" }),
    });
    const loaded = await json<{ reviewReady: boolean }>(await created.app.request(`/api/cards/${card.id}`));
    expect(loaded.reviewReady).toBe(false);

    const openRoot = await initRepo();
    await writeFile(
      path.join(openRoot, "guardrails.yaml"),
      ["version: 1", "paths:", "  allow: ['src/**']", "  deny: []", "gates:", "  requireHumanApproval: []", "budgets:", "  maxSteps: 40", "  maxMinutes: 30", "  maxTokens: 200000"].join(
        "\n",
      ),
    );
    const openApp = createApp({
      repoRoot: openRoot,
      syncAgents: true,
      streamDelayMs: 0,
      webRoot: null,
      materializeWorktrees: true,
    });
    apps.push(openApp);
    const openProject = await json<{ id: string }>(
      await openApp.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "No gate", repoRoot: openRoot }),
      }),
    );
    const openCard = await json<{ id: string; roomId: string }>(
      await openApp.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: openProject.id, title: "No gate" }),
      }),
    );
    await openApp.app.request(`/api/rooms/${openCard.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock change the worktree" }),
    });
    const openLoaded = await json<{ reviewReady: boolean }>(await openApp.app.request(`/api/cards/${openCard.id}`));
    expect(openLoaded.reviewReady).toBe(false);
  });
});
