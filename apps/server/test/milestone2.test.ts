import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, type ViocodeApp } from "../src/app.js";
import { decryptSecret, encryptSecret, loadSecretBox, maskSecret } from "../src/crypto.js";
import { HashEmbeddingProvider, cosineSimilarity } from "../src/embeddings.js";
import { MemoryStore } from "../src/memory.js";
import { QdrantClient } from "../src/qdrant.js";
import { WorktreeManager } from "../src/worktree-manager.js";
import { loadGuardrailFile } from "@viocode/core";

const exec = promisify(execFile);
const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];

function app(options: { materializeWorktrees?: boolean; repoRoot?: string } = {}): ViocodeApp {
  const created = createApp({
    repoRoot: options.repoRoot ?? repoRoot,
    syncAgents: true,
    streamDelayMs: 0,
    webRoot: null,
    materializeWorktrees: options.materializeWorktrees ?? false,
    secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "test-secret-key" }),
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

async function initRepo(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "viocode-m2-"));
  await exec("git", ["init"], { cwd: root });
  await exec("git", ["config", "user.email", "test@example.com"], { cwd: root });
  await exec("git", ["config", "user.name", "Viocode Test"], { cwd: root });
  await writeFile(path.join(root, "README.md"), "hello\n");
  await writeFile(path.join(root, "guardrails.yaml"), await (await import("node:fs/promises")).readFile(path.join(repoRoot, "guardrails.example.yaml"), "utf8"));
  await exec("git", ["add", "."], { cwd: root });
  await exec("git", ["commit", "-m", "init"], { cwd: root });
  return root;
}

describe("secret encryption", () => {
  it("round-trips AES-256-GCM and masks previews", () => {
    const box = loadSecretBox({ VIOCODE_SECRET_KEY: "unit-test-secret" });
    const encrypted = encryptSecret("sk-ant-secret-value", box.key);
    expect(encrypted).not.toContain("sk-ant-secret-value");
    expect(decryptSecret(encrypted, box.key)).toBe("sk-ant-secret-value");
    expect(maskSecret("sk-ant-secret-value")).toMatch(/\*+alue$/);
  });

  it("stores provider keys encrypted and never returns the raw secret", async () => {
    const { app: api } = app();
    const saved = await json<{ secretPreview: string | null; hasSecret: boolean }>(
      await api.request("/api/providers", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "api-anthropic", secret: "sk-ant-live-key-1234" }),
      }),
    );
    expect(saved.hasSecret).toBe(true);
    expect(saved.secretPreview).toContain("1234");
    expect(JSON.stringify(saved)).not.toContain("sk-ant-live-key-1234");
    const listed = await json<Array<{ secretPreview: string | null }>>(await api.request("/api/providers"));
    expect(JSON.stringify(listed)).not.toContain("sk-ant-live-key-1234");
    expect(listed[0]?.secretPreview).toContain("1234");
  });
});

describe("agent profiles", () => {
  it("creates a profile, stores masked env vars, and routes @backend with those vars", async () => {
    const created = app();
    const agent = await json<{ id: string; handle: string }>(
      await created.app.request("/api/agent-profiles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Backend",
          handle: "@backend",
          provider: "mock",
          instructions: "Prefer small diffs.",
        }),
      }),
    );
    expect(agent.handle).toBe("backend");

    const env = await json<{ key: string; valuePreview: string }>(
      await created.app.request(`/api/agent-profiles/${agent.id}/env`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: "BITBUCKET_TOKEN", value: "bb-secret-token" }),
      }),
    );
    expect(env.key).toBe("BITBUCKET_TOKEN");
    expect(env.valuePreview).not.toContain("bb-secret-token");

    const profile = await json<{ envVars: Array<{ valuePreview: string }>; instructions: string }>(
      await created.app.request(`/api/agent-profiles/${agent.id}`),
    );
    expect(profile.instructions).toBe("Prefer small diffs.");
    expect(JSON.stringify(profile)).not.toContain("bb-secret-token");

    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Profiles" }),
      }),
    );
    const card = await json<{ roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Use backend" }),
      }),
    );
    await created.app.request(`/api/rooms/${card.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@backend ship the token change" }),
    });
    const messages = await json<Array<{ authorName: string; body: string }>>(
      await created.app.request(`/api/rooms/${card.roomId}/messages`),
    );
    const reply = messages.find((message) => message.authorName === "Backend");
    expect(reply?.body).toContain("Prefer small diffs.");
    expect(reply?.body).toContain("BITBUCKET_TOKEN");
    expect(reply?.body).not.toContain("bb-secret-token");
  });
});

describe("semantic memory", () => {
  it("stores, searches, and ranks memories with the hash fallback", async () => {
    const created = app();
    const agent = await json<{ id: string }>(
      await created.app.request("/api/agent-profiles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Memory", handle: "memory", provider: "mock" }),
      }),
    );
    await created.app.request(`/api/agent-profiles/${agent.id}/memories`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "The billing service uses Postgres advisory locks." }),
    });
    await created.app.request(`/api/agent-profiles/${agent.id}/memories`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Frontend cards use the kanban board." }),
    });
    const hits = await json<Array<{ text: string; score?: number }>>(
      await created.app.request(`/api/agent-profiles/${agent.id}/memories/search`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "postgres billing locks" }),
      }),
    );
    expect(hits[0]?.text).toContain("billing service");
    expect((hits[0]?.score ?? 0) > (hits[1]?.score ?? 0)).toBe(true);
  });

  it("indexes and searches through a mocked Qdrant client", async () => {
    const created = app();
    const points: Array<{ id: string; vector: number[] }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/readyz")) return new Response("ok");
      if (url.includes("/collections/viocode_memories") && (!init || init.method === undefined || init.method === "GET")) {
        return new Response("missing", { status: 404 });
      }
      if (url.endsWith("/collections/viocode_memories") && init?.method === "PUT") {
        return new Response("{}", { status: 200 });
      }
      if (url.includes("/points?wait=true") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { points: Array<{ payload: { memoryId: string }; vector: number[] }> };
        points.push({ id: body.points[0]?.payload.memoryId ?? "", vector: body.points[0]?.vector ?? [] });
        return new Response("{}", { status: 200 });
      }
      if (url.includes("/points/search")) {
        return Response.json({
          result: points.map((point) => ({ id: point.id, score: 0.91, payload: { memoryId: point.id } })),
        });
      }
      return new Response("{}", { status: 200 });
    };
    const memory = new MemoryStore(created.store, new HashEmbeddingProvider(), new QdrantClient("http://qdrant.test", "viocode_memories", fetchImpl));
    const agent = await created.store.createAgent({ name: "Q", handle: "qagent", provider: "mock" });
    const stored = await memory.add({ agentId: agent.id, text: "Qdrant stores the billing embedding." });
    const hits = await memory.search("billing embedding", { agentId: agent.id }, 3);
    expect(hits[0]?.id).toBe(stored.id);
    expect(hits[0]?.score).toBe(0.91);
  });

  it("computes cosine similarity for identical hash vectors", async () => {
    const embeddings = new HashEmbeddingProvider();
    const left = await embeddings.embed("git worktree factory");
    const right = await embeddings.embed("git worktree factory");
    expect(cosineSimilarity(left, right)).toBeGreaterThan(0.99);
  });
});

describe("worktree manager", () => {
  it("creates a worktree, records a real diff, enforces guardrails, and cleans up", async () => {
    const root = await initRepo();
    try {
      const manager = new WorktreeManager();
      const card = {
        id: "crd_worktree1",
        projectId: "prj_test",
        roomId: "rom_test",
        title: "Worktree card",
        body: "",
        status: "in_progress" as const,
        externalKey: null,
        branchName: "viocode/card-crd_worktree1",
        worktreePath: ".viocode/worktrees/crd_worktree1",
        pullRequestUrl: null,
        pullRequestNumber: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const worktreePath = await manager.ensureWorktree(root, card);
      await mkdirSafe(path.join(worktreePath, "src"));
      await writeFile(path.join(worktreePath, "src", "app.ts"), "export const ready = true;\n");
      await writeFile(path.join(worktreePath, ".env"), "SECRET=1\n");
      const changed = await manager.changedFiles(worktreePath);
      expect(changed).toEqual(expect.arrayContaining(["src/app.ts", ".env"]));
      const policy = loadGuardrailFile(path.join(root, "guardrails.yaml"));
      const decisions = manager.evaluateChanges(policy, changed);
      expect(decisions.find((item) => item.path === "src/app.ts")?.decision).toBe("allow");
      expect(decisions.find((item) => item.path === ".env")?.decision).toBe("deny");
      const diff = await manager.diff(worktreePath);
      expect(diff.files.some((file) => file.path === "src/app.ts")).toBe(true);
      expect(diff.unified).toContain("export const ready = true;");
      await manager.removeWorktree(root, card);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("runs the mock agent inside a card worktree and serves the real diff", async () => {
    const root = await initRepo();
    try {
      const created = app({ materializeWorktrees: true, repoRoot: root });
      const project = await json<{ id: string }>(
        await created.app.request("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Factory", repoRoot: root }),
        }),
      );
      const card = await json<{ id: string; roomId: string }>(
        await created.app.request("/api/cards", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: project.id, title: "Real diff" }),
        }),
      );
      await created.app.request(`/api/rooms/${card.roomId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "@mock change the worktree" }),
      });
      const review = await json<{ source: string; files: Array<{ path: string }> }>(
        await created.app.request(`/api/cards/${card.id}/review`),
      );
      expect(review.source).toBe("worktree");
      expect(review.files.some((file) => file.path === "src/viocode-mock.ts")).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("inline review comments", () => {
  it("stores a line comment and posts it into the card room", async () => {
    const created = app();
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Review" }),
      }),
    );
    const card = await json<{ id: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Comment on the diff" }),
      }),
    );
    const posted = await json<{ comment: { filePath: string; line: number; messageId: string }; message: { body: string } }>(
      await created.app.request(`/api/cards/${card.id}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ filePath: "src/app.ts", line: 4, body: "Please rename this helper." }),
      }),
    );
    expect(posted.comment.filePath).toBe("src/app.ts");
    expect(posted.comment.line).toBe(4);
    expect(posted.message.body).toContain("Please rename this helper.");
    const comments = await json<Array<{ body: string }>>(await created.app.request(`/api/cards/${card.id}/comments`));
    expect(comments).toHaveLength(1);
    const messages = await json<Array<{ body: string }>>(await created.app.request(`/api/rooms/${card.roomId}/messages`));
    expect(messages.some((message) => message.body.includes("src/app.ts:4"))).toBe(true);
    const review = await json<{ comments: Array<{ body: string }> }>(await created.app.request(`/api/cards/${card.id}/review`));
    expect(review.comments[0]?.body).toBe("Please rename this helper.");
  });
});

async function mkdirSafe(dir: string): Promise<void> {
  await (await import("node:fs/promises")).mkdir(dir, { recursive: true });
}
