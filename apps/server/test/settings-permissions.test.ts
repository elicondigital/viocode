import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startRunnerConnection } from "../../../packages/runner/src/connect.js";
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

async function waitForReady(socket: WebSocket): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for room socket")), 4000);
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on("message", (data) => {
      try {
        const payload = JSON.parse(String(data)) as { type?: string };
        if (payload.type === "ready") {
          clearTimeout(timer);
          resolve();
        }
      } catch {
        /* ignore */
      }
    });
  });
}

async function waitForClose(socket: WebSocket): Promise<{ code: number; reason: string }> {
  if (socket.readyState === WebSocket.CLOSED) return { code: 1000, reason: "" };
  return await new Promise((resolve) => {
    socket.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
  });
}

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 4000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for condition");
}

describe("settings permissions", () => {
  it("lets a solo workspace owner manage organization settings", async () => {
    const created = app();
    const cookie = await register(created.app, "ada@acme.dev", "Ada");
    const orgs = await json<Array<{ id: string; role: string; kind: string }>>(
      await created.app.request("/api/organizations", { headers: { cookie } }),
    );
    expect(orgs[0]?.role).toBe("owner");
    const provider = await created.app.request("/api/providers", {
      method: "PUT",
      headers: authed(cookie),
      body: JSON.stringify({ kind: "api-openai", secret: "sk-solo-secret" }),
    });
    expect(provider.status).toBe(200);
    const agent = await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: authed(cookie),
      body: JSON.stringify({ name: "Solo", handle: "solo", provider: "mock" }),
    });
    expect(agent.status).toBe(201);
  });

  it("blocks members from mutating organization settings and hides secrets", async () => {
    const created = app();
    const ownerCookie = await register(created.app, "owner@acme.dev", "Owner");
    const memberCookie = await register(created.app, "member@acme.dev", "Member");
    const org = await json<{ id: string; inviteCode: string }>(
      await created.app.request("/api/organizations", {
        method: "POST",
        headers: authed(ownerCookie),
        body: JSON.stringify({ name: "Acme Studio" }),
      }),
    );
    await created.app.request("/api/providers", {
      method: "PUT",
      headers: authed(ownerCookie, org.id),
      body: JSON.stringify({ kind: "api-openai", secret: "sk-org-secret" }),
    });
    const agent = await json<{ id: string }>(
      await created.app.request("/api/agent-profiles", {
        method: "POST",
        headers: authed(ownerCookie, org.id),
        body: JSON.stringify({ name: "Shared", handle: "shared", provider: "mock" }),
      }),
    );
    await created.app.request(`/api/agent-profiles/${agent.id}/env`, {
      method: "PUT",
      headers: authed(ownerCookie, org.id),
      body: JSON.stringify({ key: "GITHUB_TOKEN", value: "ghp_secret" }),
    });
    const joined = await created.app.request("/api/organizations/join", {
      method: "POST",
      headers: authed(memberCookie),
      body: JSON.stringify({ name: "Acme Studio", code: org.inviteCode }),
    });
    expect(joined.status).toBe(200);

    const memberProviders = await json<Array<{ secretPreview: string | null; hasSecret: boolean }>>(
      await created.app.request("/api/providers", { headers: authed(memberCookie, org.id) }),
    );
    expect(memberProviders[0]?.hasSecret).toBe(true);
    expect(memberProviders[0]?.secretPreview).toBeNull();

    const memberPut = await created.app.request("/api/providers", {
      method: "PUT",
      headers: authed(memberCookie, org.id),
      body: JSON.stringify({ kind: "api-openai", secret: "sk-member" }),
    });
    expect(memberPut.status).toBe(403);

    const memberSettings = await created.app.request("/api/settings", {
      method: "PATCH",
      headers: authed(memberCookie, org.id),
      body: JSON.stringify({ embeddingProvider: "openai" }),
    });
    expect(memberSettings.status).toBe(403);

    const memberAgent = await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: authed(memberCookie, org.id),
      body: JSON.stringify({ name: "Nope", handle: "nope", provider: "mock" }),
    });
    expect(memberAgent.status).toBe(403);

    const listed = await json<Array<{ handle: string; envVars: unknown[] }>>(
      await created.app.request("/api/agent-profiles", { headers: authed(memberCookie, org.id) }),
    );
    expect(listed.map((item) => item.handle)).toContain("shared");
    expect(listed.find((item) => item.handle === "shared")?.envVars).toEqual([]);

    const memberEnv = await created.app.request(`/api/agent-profiles/${agent.id}/env`, {
      method: "PUT",
      headers: authed(memberCookie, org.id),
      body: JSON.stringify({ key: "GITHUB_TOKEN", value: "stolen" }),
    });
    expect(memberEnv.status).toBe(403);

    const invite = await created.app.request(`/api/organizations/${org.id}/invite-code`, {
      method: "POST",
      headers: authed(memberCookie, org.id),
    });
    expect(invite.status).toBe(403);
  });

  it("lets members set their own folder and edit board settings", async () => {
    const created = app();
    const ownerCookie = await register(created.app, "owner@acme.dev", "Owner");
    const memberCookie = await register(created.app, "member@acme.dev", "Member");
    const org = await json<{ id: string; inviteCode: string }>(
      await created.app.request("/api/organizations", {
        method: "POST",
        headers: authed(ownerCookie),
        body: JSON.stringify({ name: "Board Org" }),
      }),
    );
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: authed(ownerCookie, org.id),
        body: JSON.stringify({ name: "Shared Board" }),
      }),
    );
    await created.app.request("/api/organizations/join", {
      method: "POST",
      headers: authed(memberCookie),
      body: JSON.stringify({ name: "Board Org", code: org.inviteCode }),
    });
    const folder = await created.app.request(`/api/projects/${project.id}/attach-repo`, {
      method: "POST",
      headers: authed(memberCookie, org.id),
      body: JSON.stringify({ repoPath: repoRoot }),
    });
    expect(folder.status).toBe(200);
    const workflow = await created.app.request(`/api/projects/${project.id}/workflow`, {
      method: "PUT",
      headers: authed(memberCookie, org.id),
      body: JSON.stringify({
        columns: [
          { key: "backlog", label: "Backlog" },
          { key: "done", label: "Done" },
        ],
      }),
    });
    expect(workflow.status).toBe(200);
  });

  it("promotes members and refuses to remove or demote the last admin", async () => {
    const created = app();
    const ownerCookie = await register(created.app, "owner@acme.dev", "Owner");
    const memberCookie = await register(created.app, "member@acme.dev", "Member");
    const org = await json<{ id: string; inviteCode: string }>(
      await created.app.request("/api/organizations", {
        method: "POST",
        headers: authed(ownerCookie),
        body: JSON.stringify({ name: "Role Org" }),
      }),
    );
    await created.app.request("/api/organizations/join", {
      method: "POST",
      headers: authed(memberCookie),
      body: JSON.stringify({ name: "Role Org", code: org.inviteCode }),
    });
    const members = await json<Array<{ userId: string; handle: string; role: string }>>(
      await created.app.request(`/api/organizations/${org.id}/members`, { headers: { cookie: ownerCookie } }),
    );
    const owner = members.find((item) => item.handle === "owner");
    const member = members.find((item) => item.handle === "member");
    expect(owner?.userId).toBeTruthy();
    expect(member?.userId).toBeTruthy();

    const lastDemote = await created.app.request(`/api/organizations/${org.id}/members/${owner?.userId}`, {
      method: "PATCH",
      headers: authed(ownerCookie),
      body: JSON.stringify({ role: "member" }),
    });
    expect(lastDemote.status).toBe(403);

    const lastRemove = await created.app.request(`/api/organizations/${org.id}/members/${owner?.userId}`, {
      method: "DELETE",
      headers: authed(ownerCookie),
    });
    expect(lastRemove.status).toBe(403);

    const promote = await created.app.request(`/api/organizations/${org.id}/members/${member?.userId}`, {
      method: "PATCH",
      headers: authed(ownerCookie),
      body: JSON.stringify({ role: "admin" }),
    });
    expect(promote.status).toBe(200);

    const demoteOwner = await created.app.request(`/api/organizations/${org.id}/members/${owner?.userId}`, {
      method: "PATCH",
      headers: authed(ownerCookie),
      body: JSON.stringify({ role: "member" }),
    });
    expect(demoteOwner.status).toBe(403);
  });

  it("prevents an admin from changing or removing the organization owner", async () => {
    const created = app();
    const ownerCookie = await register(created.app, "owner@acme.dev", "Owner");
    const adminCookie = await register(created.app, "admin@acme.dev", "Admin");
    const org = await json<{ id: string; inviteCode: string }>(
      await created.app.request("/api/organizations", {
        method: "POST",
        headers: authed(ownerCookie),
        body: JSON.stringify({ name: "Owner Org" }),
      }),
    );
    await created.app.request("/api/organizations/join", {
      method: "POST",
      headers: authed(adminCookie),
      body: JSON.stringify({ name: "Owner Org", code: org.inviteCode }),
    });
    const members = await json<Array<{ userId: string; handle: string }>>(
      await created.app.request(`/api/organizations/${org.id}/members`, { headers: { cookie: ownerCookie } }),
    );
    const owner = members.find((item) => item.handle === "owner");
    const admin = members.find((item) => item.handle === "admin");
    const promote = await created.app.request(`/api/organizations/${org.id}/members/${admin?.userId}`, {
      method: "PATCH",
      headers: authed(ownerCookie),
      body: JSON.stringify({ role: "admin" }),
    });
    expect(promote.status).toBe(200);

    const demote = await created.app.request(`/api/organizations/${org.id}/members/${owner?.userId}`, {
      method: "PATCH",
      headers: authed(adminCookie),
      body: JSON.stringify({ role: "member" }),
    });
    expect(demote.status).toBe(403);

    const remove = await created.app.request(`/api/organizations/${org.id}/members/${owner?.userId}`, {
      method: "DELETE",
      headers: authed(adminCookie),
    });
    expect(remove.status).toBe(403);

    const stillOwner = await json<Array<{ handle: string; role: string }>>(
      await created.app.request(`/api/organizations/${org.id}/members`, { headers: { cookie: ownerCookie } }),
    );
    expect(stillOwner.find((item) => item.handle === "owner")?.role).toBe("owner");
  });

  it("cuts off a removed member and lets the next request land in their personal workspace", async () => {
    const created = app();
    const ownerCookie = await register(created.app, "owner@acme.dev", "Owner");
    const memberCookie = await register(created.app, "member@acme.dev", "Member");
    const org = await json<{ id: string; inviteCode: string }>(
      await created.app.request("/api/organizations", {
        method: "POST",
        headers: authed(ownerCookie),
        body: JSON.stringify({ name: "Cutoff Org" }),
      }),
    );
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: authed(ownerCookie, org.id),
        body: JSON.stringify({ name: "Cutoff Board" }),
      }),
    );
    await created.app.request("/api/organizations/join", {
      method: "POST",
      headers: authed(memberCookie),
      body: JSON.stringify({ name: "Cutoff Org", code: org.inviteCode }),
    });
    const room = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: authed(memberCookie, org.id),
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "general" }),
      }),
    );
    const members = await json<Array<{ userId: string; handle: string }>>(
      await created.app.request(`/api/organizations/${org.id}/members`, { headers: { cookie: ownerCookie } }),
    );
    const member = members.find((item) => item.handle === "member");
    const token = await json<{ token: string }>(
      await created.app.request("/api/auth/tokens", {
        method: "POST",
        headers: authed(memberCookie, org.id),
        body: JSON.stringify({}),
      }),
    );

    const server = await listen(created);
    const roomSocket = new WebSocket(`ws://127.0.0.1:${server.port}/ws?roomId=${encodeURIComponent(room.id)}&token=${encodeURIComponent(token.token)}`);
    const connection = startRunnerConnection({
      server: `http://127.0.0.1:${server.port}`,
      token: token.token,
      name: "member-runner",
      reconnect: false,
      log: () => undefined,
    });
    try {
      await waitForReady(roomSocket);
      await waitFor(async () => {
        const rows = await json<Array<{ name: string }>>(
          await created.app.request("/api/runners", { headers: authed(memberCookie, org.id) }),
        );
        return rows[0] ?? null;
      });

      const removed = await created.app.request(`/api/organizations/${org.id}/members/${member?.userId}`, {
        method: "DELETE",
        headers: authed(ownerCookie),
      });
      expect(removed.status).toBe(200);

      await waitForClose(roomSocket);
      await waitFor(async () => {
        const rows = await json<Array<{ name: string }>>(
          await created.app.request("/api/runners", { headers: authed(ownerCookie, org.id) }),
        );
        return rows.length === 0 ? true : null;
      });

      const next = await created.app.request("/api/projects", { headers: authed(memberCookie, org.id) });
      expect(next.status).toBe(200);
      const projects = await json<Array<{ id: string }>>(next);
      expect(projects.map((item) => item.id)).not.toContain(project.id);

      const retry = new WebSocket(`ws://127.0.0.1:${server.port}/ws?roomId=${encodeURIComponent(room.id)}&token=${encodeURIComponent(token.token)}`);
      const closed = await waitForClose(retry);
      expect(closed.code).toBe(1008);
    } finally {
      connection.close();
      roomSocket.close();
      await server.close();
    }
  });

  it("lets a user update their own profile", async () => {
    const created = app();
    const cookie = await register(created.app, "ada@acme.dev", "Ada");
    const saved = await created.app.request("/api/auth/me", {
      method: "PATCH",
      headers: authed(cookie),
      body: JSON.stringify({ displayName: "Ada Lovelace", handle: "ada" }),
    });
    expect(saved.status).toBe(200);
    const body = await json<{ user: { displayName: string; handle: string } }>(saved);
    expect(body.user.displayName).toBe("Ada Lovelace");
    expect(body.user.handle).toBe("ada");
  });
});
