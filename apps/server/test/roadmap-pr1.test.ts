import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, type ViocodeApp } from "../src/app.js";

const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];
const tempDirs: string[] = [];

function app(authMode: "local" | "required" = "local"): ViocodeApp {
  const created = createApp({ repoRoot, syncAgents: true, streamDelayMs: 0, webRoot: null, authMode });
  apps.push(created);
  return created;
}

afterEach(async () => {
  for (const created of apps) created.close();
  apps.length = 0;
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

function authed(cookie: string, orgId?: string): Record<string, string> {
  return {
    cookie,
    "content-type": "application/json",
    ...(orgId ? { "x-viocode-org": orgId } : {}),
  };
}

describe("roadmap PR 1", () => {
  it("isolates tenants so User A cannot see User B projects, agents, or settings", async () => {
    const { app: api } = app("required");
    const cookieA = await register(api, "ada@acme.dev", "Ada");
    const cookieB = await register(api, "bob@acme.dev", "Bob");

    const projectA = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: authed(cookieA),
        body: JSON.stringify({ name: "Ada Board" }),
      }),
    );
    await api.request("/api/agent-profiles", {
      method: "POST",
      headers: authed(cookieA),
      body: JSON.stringify({ name: "Ada Agent", handle: "ada", provider: "mock" }),
    });
    await api.request("/api/settings", {
      method: "PATCH",
      headers: authed(cookieA),
      body: JSON.stringify({ controlPlaneUrl: "http://ada.example" }),
    });
    await api.request("/api/providers", {
      method: "PUT",
      headers: authed(cookieA),
      body: JSON.stringify({ kind: "api-openai", secret: "sk-ada-secret" }),
    });

    const projectsB = await json<Array<{ id: string }>>(await api.request("/api/projects", { headers: { cookie: cookieB } }));
    expect(projectsB.map((item) => item.id)).not.toContain(projectA.id);
    const hidden = await api.request(`/api/projects/${projectA.id}`, { headers: { cookie: cookieB } });
    expect(hidden.status).toBe(404);

    const agentsB = await json<Array<{ handle: string }>>(await api.request("/api/agent-profiles", { headers: { cookie: cookieB } }));
    expect(agentsB.map((item) => item.handle)).not.toContain("ada");

    const settingsB = await json<{ controlPlaneUrl: string }>(await api.request("/api/settings", { headers: { cookie: cookieB } }));
    expect(settingsB.controlPlaneUrl).not.toBe("http://ada.example");

    const providersB = await json<Array<{ kind: string }>>(await api.request("/api/providers", { headers: { cookie: cookieB } }));
    expect(providersB).toHaveLength(0);
  });

  it("creates an organization, shares an invite code, and lets a member join by name and code", async () => {
    const { app: api } = app("required");
    const cookieA = await register(api, "owner@acme.dev", "Owner");
    const cookieB = await register(api, "member@acme.dev", "Member");

    const created = await json<{ id: string; name: string; inviteCode: string }>(
      await api.request("/api/organizations", {
        method: "POST",
        headers: authed(cookieA),
        body: JSON.stringify({ name: "Acme Studio" }),
      }),
    );
    expect(created.inviteCode).toBeTruthy();

    const project = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: authed(cookieA, created.id),
        body: JSON.stringify({ name: "Shared Board" }),
      }),
    );
    await api.request("/api/agent-profiles", {
      method: "POST",
      headers: authed(cookieA, created.id),
      body: JSON.stringify({ name: "Shared Agent", handle: "shared", provider: "mock" }),
    });

    const beforeJoin = await json<Array<{ id: string }>>(
      await api.request("/api/projects", { headers: authed(cookieB, created.id) }),
    );
    expect(beforeJoin.map((item) => item.id)).not.toContain(project.id);

    const joined = await api.request("/api/organizations/join", {
      method: "POST",
      headers: authed(cookieB),
      body: JSON.stringify({ name: "acme studio", code: created.inviteCode }),
    });
    expect(joined.status).toBe(200);

    const sharedProjects = await json<Array<{ id: string }>>(
      await api.request("/api/projects", { headers: authed(cookieB, created.id) }),
    );
    expect(sharedProjects.map((item) => item.id)).toContain(project.id);

    const sharedAgents = await json<Array<{ handle: string }>>(
      await api.request("/api/agent-profiles", { headers: authed(cookieB, created.id) }),
    );
    expect(sharedAgents.map((item) => item.handle)).toContain("shared");

    const members = await json<Array<{ handle: string }>>(
      await api.request(`/api/organizations/${created.id}/members`, { headers: { cookie: cookieA } }),
    );
    expect(members.map((item) => item.handle).sort()).toEqual(["member", "owner"]);
  });

  it("creates multiple project boards with distinct working directories", async () => {
    const { app: api } = app();
    const first = await json<{ id: string; repoRoot: string | null }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Alpha", repoRoot: "/repos/alpha" }),
      }),
    );
    const second = await json<{ id: string; repoRoot: string | null }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Beta", repoRoot: "/repos/beta" }),
      }),
    );
    expect(first.repoRoot).toBe("/repos/alpha");
    expect(second.repoRoot).toBe("/repos/beta");

    const listed = await json<Array<{ id: string; repoRoot: string | null }>>(await api.request("/api/projects"));
    expect(listed.map((item) => item.id).sort()).toEqual([first.id, second.id].sort());

    const updated = await json<{ repoRoot: string | null }>(
      await api.request(`/api/projects/${second.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repoRoot: "/repos/beta-next" }),
      }),
    );
    expect(updated.repoRoot).toBe("/repos/beta-next");
  });

  it("sets a per-room working directory and uses it during agent dispatch", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "viocode-room-"));
    tempDirs.push(dir);
    const { app: api } = app();
    const project = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Rooms", repoRoot: "/repos/default" }),
      }),
    );
    const room = await json<{ id: string; workingDir: string | null }>(
      await api.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Repo room", workingDir: dir }),
      }),
    );
    expect(room.workingDir).toBe(dir);

    const patched = await json<{ workingDir: string | null }>(
      await api.request(`/api/rooms/${room.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workingDir: dir }),
      }),
    );
    expect(patched.workingDir).toBe(dir);

    await api.request("/api/agent-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Mock", handle: "mock", provider: "mock" }),
    });
    const posted = await api.request(`/api/rooms/${room.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@mock write in this room" }),
    });
    expect(posted.status).toBe(201);
    const written = await import("node:fs/promises").then((fs) => fs.readFile(path.join(dir, "src", "viocode-mock.ts"), "utf8"));
    expect(written).toContain("write in this room");
  });

  it("customizes workflow columns and moves cards into custom statuses", async () => {
    const { app: api } = app();
    const project = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Workflow" }),
      }),
    );
    const defaults = await json<Array<{ key: string; label: string }>>(await api.request(`/api/projects/${project.id}/workflow`));
    expect(defaults.map((column) => column.key)).toEqual(["backlog", "in_progress", "review", "done"]);

    const saved = await json<Array<{ key: string; label: string }>>(
      await api.request(`/api/projects/${project.id}/workflow`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          columns: [
            { key: "done", label: "Shipped" },
            { key: "qa", label: "QA" },
            { key: "backlog", label: "Inbox" },
          ],
        }),
      }),
    );
    expect(saved.map((column) => column.key)).toEqual(["done", "qa", "backlog"]);
    expect(saved.map((column) => column.label)).toEqual(["Shipped", "QA", "Inbox"]);

    const card = await json<{ id: string; status: string }>(
      await api.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Custom flow", status: "qa" }),
      }),
    );
    expect(card.status).toBe("qa");

    const moved = await json<{ status: string }>(
      await api.request(`/api/cards/${card.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "done" }),
      }),
    );
    expect(moved.status).toBe("done");

    const board = await json<{ columns: Array<{ id: string; title: string; cards: Array<{ id: string }> }> }>(
      await api.request(`/api/projects/${project.id}/board`),
    );
    expect(board.columns.map((column) => column.id)).toEqual(["done", "qa", "backlog"]);
    expect(board.columns.find((column) => column.id === "done")?.cards.map((item) => item.id)).toContain(card.id);
  });

  it("deletes an agent and deletes a room", async () => {
    const { app: api } = app();
    const agent = await json<{ id: string }>(
      await api.request("/api/agent-profiles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Temp", handle: "temp", provider: "mock" }),
      }),
    );
    await api.request(`/api/agent-profiles/${agent.id}/env`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "TOKEN", value: "secret" }),
    });
    const deletedAgent = await api.request(`/api/agent-profiles/${agent.id}`, { method: "DELETE" });
    expect(deletedAgent.status).toBe(200);
    const missingAgent = await api.request(`/api/agent-profiles/${agent.id}`);
    expect(missingAgent.status).toBe(404);

    const project = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Cleanup" }),
      }),
    );
    const room = await json<{ id: string }>(
      await api.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Scratch" }),
      }),
    );
    await api.request(`/api/rooms/${room.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "hello" }),
    });
    const deletedRoom = await api.request(`/api/rooms/${room.id}`, { method: "DELETE" });
    expect(deletedRoom.status).toBe(200);
    const missingRoom = await api.request(`/api/rooms/${room.id}`);
    expect(missingRoom.status).toBe(404);

    const card = await json<{ id: string; roomId: string }>(
      await api.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Card room" }),
      }),
    );
    const deletedCardRoom = await api.request(`/api/rooms/${card.roomId}`, { method: "DELETE" });
    expect(deletedCardRoom.status).toBe(200);
    const missingCard = await api.request(`/api/cards/${card.id}`);
    expect(missingCard.status).toBe(404);
  });
});
