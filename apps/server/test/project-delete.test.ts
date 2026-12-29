import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, createConfiguredApp, type ViocodeApp } from "../src/app.js";
import { loadSecretBox } from "../src/crypto.js";

const repoRoot = path.resolve(".");
const POSTGRES_URL = process.env.VIOCODE_TEST_POSTGRES_URL ?? "postgres://viocode:viocode@127.0.0.1:5432/viocode";
const apps: ViocodeApp[] = [];
const tempDirs: string[] = [];
const createdDatabases: string[] = [];

async function app(options: { authMode?: "local" | "required"; databaseUrl?: string } = {}): Promise<ViocodeApp> {
  const dataDir = await mkdtemp(path.join(tmpdir(), "viocode-project-delete-"));
  tempDirs.push(dataDir);
  const created = options.databaseUrl
    ? await createConfiguredApp({
        repoRoot,
        databaseUrl: options.databaseUrl,
        dataDir,
        syncAgents: true,
        streamDelayMs: 0,
        webRoot: null,
        authMode: options.authMode ?? "local",
        secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "project-delete-secret" }),
      })
    : createApp({
        repoRoot,
        dataDir,
        syncAgents: true,
        streamDelayMs: 0,
        webRoot: null,
        authMode: options.authMode ?? "local",
        secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "project-delete-secret" }),
      });
  apps.push(created);
  return created;
}

afterEach(async () => {
  for (const created of apps) created.close();
  apps.length = 0;
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
  if (createdDatabases.length === 0) return;
  const admin = postgres(POSTGRES_URL, { max: 1 });
  try {
    for (const name of createdDatabases) {
      await admin.unsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}' AND pid <> pg_backend_pid()`,
      );
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name}`);
    }
  } finally {
    createdDatabases.length = 0;
    await admin.end({ timeout: 5 });
  }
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

function authed(cookie: string, orgId?: string): Record<string, string> {
  return {
    cookie,
    "content-type": "application/json",
    ...(orgId ? { "x-viocode-org": orgId } : {}),
  };
}

async function postgresAvailable(): Promise<boolean> {
  const sql = postgres(POSTGRES_URL, { max: 1, connect_timeout: 3 });
  try {
    await sql`select 1`;
    return true;
  } catch {
    return false;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function createTempDatabase(): Promise<string> {
  const name = `viocode_project_delete_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const admin = postgres(POSTGRES_URL, { max: 1 });
  try {
    await admin.unsafe(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end({ timeout: 5 });
  }
  createdDatabases.push(name);
  const url = new URL(POSTGRES_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

describe("project rename and delete", () => {
  it("renames a board through PATCH", async () => {
    const { app: api } = await app();
    const project = await json<{ id: string; name: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Old name" }),
      }),
    );
    const renamed = await json<{ name: string }>(
      await api.request(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "New name" }),
      }),
    );
    expect(renamed.name).toBe("New name");
    const listed = await json<Array<{ id: string; name: string }>>(await api.request("/api/projects"));
    expect(listed.find((item) => item.id === project.id)?.name).toBe("New name");
  });

  it("lets a member rename a board and blocks member deletes", async () => {
    const created = await app({ authMode: "required" });
    const ownerCookie = await register(created.app, "ada@acme.dev", "Ada");
    const memberCookie = await register(created.app, "bob@acme.dev", "Bob");
    const org = await json<{ id: string; inviteCode: string }>(
      await created.app.request("/api/organizations", {
        method: "POST",
        headers: authed(ownerCookie),
        body: JSON.stringify({ name: "Acme" }),
      }),
    );
    const joined = await created.app.request("/api/organizations/join", {
      method: "POST",
      headers: authed(memberCookie),
      body: JSON.stringify({ name: "Acme", code: org.inviteCode }),
    });
    expect(joined.status).toBe(200);

    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: authed(ownerCookie, org.id),
        body: JSON.stringify({ name: "Shared board" }),
      }),
    );
    const renamed = await created.app.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: authed(memberCookie, org.id),
      body: JSON.stringify({ name: "Member rename" }),
    });
    expect(renamed.status).toBe(200);
    expect((await json<{ name: string }>(renamed)).name).toBe("Member rename");

    const denied = await created.app.request(`/api/projects/${project.id}`, {
      method: "DELETE",
      headers: authed(memberCookie, org.id),
    });
    expect(denied.status).toBe(403);
    expect((await json<{ error: { message: string } }>(denied)).error.message).toMatch(/owners and admins/i);
    expect((await created.app.request(`/api/projects/${project.id}`, { headers: authed(ownerCookie, org.id) })).status).toBe(200);
  });

  it("deletes board rows, keeps DMs, and leaves another board intact", async () => {
    const created = await app();
    await assertDeleteCascade(created);
  });

  it("deletes board rows on Postgres", async () => {
    if (!(await postgresAvailable())) {
      console.error("Skipping Postgres project delete test: no Postgres at " + POSTGRES_URL);
      return;
    }
    const created = await app({ databaseUrl: await createTempDatabase() });
    await assertDeleteCascade(created);
  });
});

async function assertDeleteCascade(created: ViocodeApp): Promise<void> {
  const api = created.app;
  const keep = await json<{ id: string }>(
    await api.request("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Keep" }),
    }),
  );
  const project = await json<{ id: string }>(
    await api.request("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Remove me" }),
    }),
  );
  const card = await json<{ id: string; roomId: string }>(
    await api.request("/api/cards", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: project.id, title: "Card to remove" }),
    }),
  );
  const channel = await json<{ id: string }>(
    await api.request("/api/rooms", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: project.id, kind: "channel", title: "board-chat" }),
    }),
  );
  const message = await json<{ id: string }>(
    await api.request(`/api/rooms/${channel.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "hello board" }),
    }),
  );
  const saved = await api.request(`/api/messages/${message.id}/save`, { method: "POST" });
  expect(saved.status).toBe(201);

  const agent = await json<{ id: string }>(
    await api.request("/api/agent-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Mock", handle: "mock", provider: "mock" }),
    }),
  );
  const agentId = agent.id;
  expect(agentId).toBeTruthy();
  const dm = await json<{ id: string }>(
    await api.request("/api/dms", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ peerKind: "agent", peerId: agentId }),
    }),
  );
  const dmMessage = await api.request(`/api/rooms/${dm.id}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ body: "keep this dm" }),
  });
  expect(dmMessage.status).toBe(201);

  await created.memory.add({
    agentId: agentId!,
    projectId: project.id,
    scope: "agent",
    text: "Board memory stays after detach",
    sourceRoomId: channel.id,
    sourceCardId: card.id,
  });

  await created.store.setUserProjectPath("local", project.id, "/tmp/keep-repo");
  const running = await created.store.createAgentRun({
    roomId: channel.id,
    cardId: null,
    adapterId: "mock",
    prompt: "still running",
    status: "running",
  });

  const deleted = await api.request(`/api/projects/${project.id}`, { method: "DELETE" });
  expect(deleted.status).toBe(200);

  expect((await api.request(`/api/projects/${project.id}`)).status).toBe(404);
  expect((await api.request(`/api/cards/${card.id}`)).status).toBe(404);
  expect((await api.request(`/api/rooms/${channel.id}`)).status).toBe(404);
  expect((await api.request(`/api/projects/${keep.id}`)).status).toBe(200);
  expect((await api.request(`/api/rooms/${dm.id}`)).status).toBe(200);
  const dmMessages = await json<Array<{ body: string }>>(await api.request(`/api/rooms/${dm.id}/messages`));
  expect(dmMessages.some((item) => item.body.includes("keep this dm"))).toBe(true);

  const savedList = await json<Array<{ messageId: string }>>(await api.request("/api/saved-messages"));
  expect(savedList.map((item) => item.messageId)).not.toContain(message.id);

  const memories = await created.memory.list({ agentId: agentId! });
  const keptMemory = memories.find((item) => item.text === "Board memory stays after detach");
  expect(keptMemory).toBeTruthy();
  expect(keptMemory?.projectId).toBeNull();
  expect(keptMemory?.sourceRoomId).toBeNull();
  expect(keptMemory?.sourceCardId).toBeNull();

  expect(await created.store.getAgentRun(running.id)).toBeNull();
  expect(await created.store.getUserProjectPath("local", project.id)).toBeNull();
  expect(await created.store.listWorkflow(project.id)).toEqual([]);
  expect(await created.store.listProjectAgentRoles(project.id)).toEqual([]);
  expect(await created.store.getGitIntegration(project.id)).toBeNull();
  expect(await created.store.getJiraConfig(project.id)).toBeNull();
}
