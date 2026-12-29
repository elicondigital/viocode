import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, type ViocodeApp } from "../src/app.js";

const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];

function app(authMode: "local" | "required" = "local"): ViocodeApp {
  const created = createApp({ repoRoot, syncAgents: true, streamDelayMs: 0, webRoot: null, authMode });
  apps.push(created);
  return created;
}

afterEach(async () => {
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

describe("project groups", () => {
  it("creates, renames, and deletes groups without deleting projects", async () => {
    const { app: api } = app();
    const created = await json<{ id: string; name: string }>(
      await api.request("/api/project-groups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Work" }) }),
    );
    expect(created.name).toBe("Work");

    const project = await json<{ id: string; groupId: string | null }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Alpha", groupId: created.id }),
      }),
    );
    expect(project.groupId).toBe(created.id);

    const renamed = await json<{ name: string }>(
      await api.request(`/api/project-groups/${created.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Client work" }),
      }),
    );
    expect(renamed.name).toBe("Client work");

    const moved = await json<{ groupId: string | null }>(
      await api.request(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ groupId: null }),
      }),
    );
    expect(moved.groupId).toBeNull();

    const regrouped = await json<{ groupId: string | null }>(
      await api.request(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ groupId: created.id }),
      }),
    );
    expect(regrouped.groupId).toBe(created.id);

    const deleted = await api.request(`/api/project-groups/${created.id}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    const remaining = await json<Array<{ id: string; name: string }>>(await api.request("/api/project-groups"));
    expect(remaining).toEqual([]);
    const kept = await json<{ id: string; groupId: string | null }>(await api.request(`/api/projects/${project.id}`));
    expect(kept.id).toBe(project.id);
    expect(kept.groupId).toBeNull();
  });

  it("keeps groups inside one organization and lets a member manage them", async () => {
    const { app: api } = app("required");
    const ownerCookie = await register(api, "ada@acme.dev", "Ada");
    const memberCookie = await register(api, "bob@acme.dev", "Bob");
    const outsiderCookie = await register(api, "cara@other.dev", "Cara");

    const org = await json<{ id: string; inviteCode: string }>(
      await api.request("/api/organizations", {
        method: "POST",
        headers: authed(ownerCookie),
        body: JSON.stringify({ name: "Acme" }),
      }),
    );
    const joined = await api.request("/api/organizations/join", {
      method: "POST",
      headers: authed(memberCookie),
      body: JSON.stringify({ name: "Acme", code: org.inviteCode }),
    });
    expect(joined.status).toBe(200);

    const group = await json<{ id: string }>(
      await api.request("/api/project-groups", {
        method: "POST",
        headers: authed(memberCookie, org.id),
        body: JSON.stringify({ name: "Shared" }),
      }),
    );
    expect(group.id).toBeTruthy();

    const listed = await json<Array<{ id: string }>>(await api.request("/api/project-groups", { headers: authed(ownerCookie, org.id) }));
    expect(listed.map((item) => item.id)).toContain(group.id);

    const hidden = await api.request(`/api/project-groups/${group.id}`, {
      method: "PATCH",
      headers: authed(outsiderCookie),
      body: JSON.stringify({ name: "Stolen" }),
    });
    expect(hidden.status).toBe(404);

    const outsiderList = await json<Array<{ id: string }>>(await api.request("/api/project-groups", { headers: { cookie: outsiderCookie } }));
    expect(outsiderList.map((item) => item.id)).not.toContain(group.id);

    const project = await json<{ id: string }>(
      await api.request("/api/projects", {
        method: "POST",
        headers: authed(ownerCookie, org.id),
        body: JSON.stringify({ name: "Board" }),
      }),
    );
    const foreign = await api.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: authed(outsiderCookie),
      body: JSON.stringify({ groupId: group.id }),
    });
    expect(foreign.status).toBe(404);
  });

  it("rejects a group from another organization when creating a project", async () => {
    const { app: api } = app("required");
    const cookieA = await register(api, "ada@acme.dev", "Ada");
    const cookieB = await register(api, "bob@acme.dev", "Bob");
    const groupA = await json<{ id: string }>(
      await api.request("/api/project-groups", {
        method: "POST",
        headers: authed(cookieA),
        body: JSON.stringify({ name: "Ada group" }),
      }),
    );
    const denied = await api.request("/api/projects", {
      method: "POST",
      headers: authed(cookieB),
      body: JSON.stringify({ name: "Bob board", groupId: groupA.id }),
    });
    expect(denied.status).toBe(404);
  });
});
