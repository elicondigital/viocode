import { afterEach, describe, expect, it } from "vitest";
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
    expect(demoteOwner.status).toBe(200);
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
