import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentAdapter } from "@viocode/core";
import { createApp, type ViocodeApp } from "../src/app.js";
import { createRegistry } from "../src/agents/registry.js";
import { parseReviewReady, stripCardDirectives, stripReviewReady } from "../src/card-directives.js";

const exec = promisify(execFile);
const repoRoot = path.resolve(".");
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

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Timed out waiting for condition.");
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
});
