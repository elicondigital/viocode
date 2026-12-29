#!/usr/bin/env node
/**
 * Optional development seed. Does not run on server start.
 * Usage: VIOCODE_DEMO_SEED=1 node scripts/demo-seed.mjs
 */
const enabled = process.env.VIOCODE_DEMO_SEED === "1";
if (!enabled) {
  console.error("Refusing to seed. Set VIOCODE_DEMO_SEED=1 to populate a local development workspace.");
  process.exit(1);
}

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const base = (process.env.VIOCODE_DEMO_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "");

async function api(path, init) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`${init?.method ?? "GET"} ${path} failed: ${response.status} ${body}`);
  }
  return response.json();
}

const projects = await api("/api/projects");
const project = projects[0];
if (!project) throw new Error("No project found. Start the server once so the local workspace can seed.");

async function ensureProject(name, repoRoot) {
  const existing = (await api("/api/projects")).find((item) => item.name === name);
  if (existing) return existing;
  return api("/api/projects", { method: "POST", body: JSON.stringify({ name, repoRoot: repoRoot ?? project.repoRoot }) });
}

await ensureProject("payments-api");
await ensureProject("edge-gateway");

const existingCards = (await api(`/api/projects/${project.id}/board`)).columns.flatMap((column) => column.cards);
if (existingCards.length < 8) {
  const specs = [
    { title: "Add agent roles per project", body: "Discover teammates and delegate by role.", status: "backlog", spec: "Roles are visible on cards and in rooms." },
    { title: "Stream runner logs over WebSockets", body: "Live output with automatic reconnection.", status: "backlog" },
    { title: "Cache repository context between runs", body: "Reuse indexed files across agent runs.", status: "backlog" },
    { title: "Handle expired GitHub installations", body: "Prompt to reconnect expired installations.", status: "backlog" },
    { title: "OAuth token rotation", body: "Rotate refresh tokens and revoke reused token families.", status: "in_progress", spec: "Reuse detection revokes the token family." },
    { title: "Isolate worktrees per repository", body: "A separate checkout for every active card.", status: "in_progress" },
    { title: "Persist memory across sessions", body: "Restore context when a runner restarts.", status: "in_progress" },
    { title: "Retry webhook delivery with backoff", body: "Exponential backoff with ordered events.", status: "in_progress" },
    { title: "Enforce workspace isolation", body: "Check tenant boundaries on every API route.", status: "review", spec: "Every route is scoped to the active organization." },
    { title: "Add production approval gates", body: "Require human approval before each release.", status: "review" },
    { title: "Render media attachments inline", body: "Uploads and previews for images and video.", status: "review" },
    { title: "Resolve paths for local runners", body: "Fall back to the runner's attached repository.", status: "review" },
    { title: "Add threaded replies and reactions", body: "Organize discussions with replies and emoji.", status: "done" },
    { title: "Support custom board workflows", body: "Add, rename, and reorder workflow columns.", status: "done" },
    { title: "Speed up local runner cold starts", body: "Cache installed CLI detection between runs.", status: "done" },
    { title: "Index collective agent memory", body: "Share decisions across projects and agents.", status: "done" },
  ];
  for (const item of specs) {
    if (existingCards.some((card) => card.title === item.title)) continue;
    const card = await api("/api/cards", {
      method: "POST",
      body: JSON.stringify({ projectId: project.id, title: item.title, body: item.body, spec: item.spec ?? "", status: item.status }),
    });
    await api(`/api/cards/${card.id}`, { method: "PATCH", body: JSON.stringify({ externalKey: `VIO-${card.id.slice(-2).toUpperCase()}` }) }).catch(() => undefined);
  }
}

const channels = await api(`/api/rooms?projectId=${project.id}&kind=channel`);
for (const title of ["architecture", "releases", "incidents"]) {
  if (!channels.some((room) => room.title === title)) {
    await api("/api/rooms", { method: "POST", body: JSON.stringify({ projectId: project.id, kind: "channel", title }) });
  }
}

const agents = await api("/api/agent-profiles");
const dms = await api("/api/dms");
for (const handle of ["claude", "codex", "opencode"]) {
  const agent = agents.find((item) => item.handle === handle);
  if (!agent) continue;
  if (!dms.some((room) => room.dmPeerId === agent.id)) {
    await api("/api/dms", { method: "POST", body: JSON.stringify({ peerKind: "agent", peerId: agent.id }) });
  }
}

const board = await api(`/api/projects/${project.id}/board`);
const featured = board.columns.flatMap((column) => column.cards).find((card) => card.title === "OAuth token rotation") ?? board.columns.flatMap((column) => column.cards)[0];
if (featured) {
  await api(`/api/cards/${featured.id}`, { method: "PATCH", body: JSON.stringify({ externalKey: "VIO-42" }) }).catch(() => undefined);
  const messages = await api(`/api/rooms/${featured.roomId}/messages`);
  if (messages.filter((item) => item.authorType === "human").length < 2) {
    await api(`/api/rooms/${featured.roomId}/messages`, {
      method: "POST",
      body: JSON.stringify({ body: "Implement refresh token rotation with reuse detection and verify the staging TTL config." }),
    });
    const second = await api(`/api/rooms/${featured.roomId}/messages`, {
      method: "POST",
      body: JSON.stringify({
        body: "Refresh tokens now rotate atomically. If a used token is presented again, the entire token family is revoked.\n\n```ts\nconst session = await store.consume(tokenHash);\nif (session.used) {\n  await store.revokeFamily(session.familyId);\n  throw new TokenReuseError();\n}\nreturn store.issueNext(session, { ttl: \"14d\" });\n```\n\n`Saved to Collective Consciousness`",
      }),
    });
    await api(`/api/messages/${second.id}/reactions`, { method: "POST", body: JSON.stringify({ emoji: "👍" }) });
    await api(`/api/messages/${second.id}/reactions`, { method: "POST", body: JSON.stringify({ emoji: "🚀" }) });
    await api(`/api/rooms/${featured.roomId}/messages`, {
      method: "POST",
      body: JSON.stringify({ body: "Staging config is verified. Refresh tokens expire after 14 days.", parentMessageId: second.id }),
    });
  }
  seedWorktreeDiff(project, featured);
  const review = await api(`/api/cards/${featured.id}/review`);
  const file = review.files[0];
  if (file && review.comments.length === 0) {
    const source = review.files.find((item) => item.path.endsWith("tokens.ts")) ?? file;
    await api(`/api/cards/${featured.id}/comments`, {
      method: "POST",
      body: JSON.stringify({ filePath: source.path, line: 6, body: "Looks clean. Make sure revoked family IDs log a structured security event." }),
    }).catch(() => undefined);
  }
}

function seedWorktreeDiff(project, card) {
  const repoRoot = project.repoRoot;
  if (!repoRoot || !existsSync(repoRoot)) return;
  const worktreePath = path.isAbsolute(card.worktreePath) ? card.worktreePath : path.join(repoRoot, card.worktreePath);
  try {
    if (!existsSync(worktreePath)) {
      mkdirSync(path.dirname(worktreePath), { recursive: true });
      try {
        execFileSync("git", ["worktree", "add", "-b", card.branchName, worktreePath], { cwd: repoRoot, stdio: "ignore" });
      } catch {
        execFileSync("git", ["worktree", "add", worktreePath, card.branchName], { cwd: repoRoot, stdio: "ignore" });
      }
    }
    const target = path.join(worktreePath, "src/auth/tokens.ts");
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(
      target,
      `export async function rotateRefreshToken(token: string) {
  const hash = sha256(token);
  const session = await store.consume(hash);
  if (!session) throw new InvalidTokenError();
  if (session.used) {
    await store.revokeFamily(session.familyId);
    throw new TokenReuseError(session.familyId);
  }
  const next = await store.issueNext(session);
  return {
    refreshToken: next.token,
    expiresAt: next.expiresAt,
  };
}
`,
    );
    writeFileSync(path.join(worktreePath, "src/auth/tokens.test.ts"), `import { rotateRefreshToken } from "./tokens";\n\ntest("rotates refresh tokens", async () => {\n  expect(typeof rotateRefreshToken).toBe("function");\n});\n`);
  } catch (error) {
    console.warn("Could not seed a worktree diff:", error instanceof Error ? error.message : error);
  }
}

console.log(`Demo workspace ready at ${base}`);
console.log(`Open the board, then the card room for "${featured?.title ?? "a card"}".`);
