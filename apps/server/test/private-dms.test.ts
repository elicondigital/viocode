import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { AgentAdapter, AgentRunInput } from "@viocode/core";
import { createApp, type ViocodeApp } from "../src/app.js";
import { createRegistry } from "../src/agents/registry.js";

const repoRoot = process.cwd();
const apps: ViocodeApp[] = [];

function app(registry?: ReturnType<typeof createRegistry>): ViocodeApp {
  const created = createApp({
    repoRoot,
    syncAgents: true,
    streamDelayMs: 0,
    webRoot: null,
    authMode: "required",
    registry,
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

function recordingAdapter(seen: AgentRunInput[], output: string | ((input: AgentRunInput) => string) = "ACK"): AgentAdapter {
  return {
    id: "mock",
    label: "Mock",
    available: async () => true,
    async run(input) {
      seen.push(input);
      return { status: "succeeded", output: typeof output === "function" ? output(input) : output };
    },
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

describe("private direct messages", () => {
  it("opens a one-to-one DM without a project and reopens the same room", async () => {
    const created = app();
    const cookie = await register(created.app, "ada@acme.dev", "Ada");
    const agent = await json<{ id: string; name: string }>(
      await created.app.request("/api/agent-profiles", {
        method: "POST",
        headers: authed(cookie),
        body: JSON.stringify({ name: "Mock", handle: "mock", provider: "mock" }),
      }),
    );
    const first = await json<{ id: string; kind: string; projectId: string | null; title: string }>(
      await created.app.request("/api/dms", {
        method: "POST",
        headers: authed(cookie),
        body: JSON.stringify({ peerKind: "agent", peerId: agent.id }),
      }),
    );
    expect(first.kind).toBe("dm");
    expect(first.projectId).toBeNull();
    expect(first.title).toBe("Mock");
    const second = await json<{ id: string }>(
      await created.app.request("/api/dms", {
        method: "POST",
        headers: authed(cookie),
        body: JSON.stringify({ peerKind: "agent", peerId: agent.id }),
      }),
    );
    expect(second.id).toBe(first.id);
    const listed = await json<Array<{ id: string }>>(await created.app.request("/api/dms", { headers: { cookie } }));
    expect(listed.map((room) => room.id)).toEqual([first.id]);
  });

  it("sends every agent DM message to that agent and ignores other mentions", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set("mock", recordingAdapter(seen, "[[MEMORY:COLLECTIVE]] secret from dm\n[[CARD:CREATE]]\n{\"title\":\"Leaked\"}\n[[/CARD]]\nDone @cody"));
    const created = app(registry);
    const cookie = await register(created.app, "ada@acme.dev", "Ada");
    const mock = await json<{ id: string }>(
      await created.app.request("/api/agent-profiles", {
        method: "POST",
        headers: authed(cookie),
        body: JSON.stringify({ name: "Mock", handle: "mock", provider: "mock" }),
      }),
    );
    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: authed(cookie),
      body: JSON.stringify({ name: "Cody", handle: "cody", provider: "mock" }),
    });
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: authed(cookie),
        body: JSON.stringify({ name: "Board" }),
      }),
    );
    const dm = await json<{ id: string }>(
      await created.app.request("/api/dms", {
        method: "POST",
        headers: authed(cookie),
        body: JSON.stringify({ peerKind: "agent", peerId: mock.id }),
      }),
    );
    await created.app.request(`/api/rooms/${dm.id}/messages`, {
      method: "POST",
      headers: authed(cookie),
      body: JSON.stringify({ body: "Please look at this without a mention" }),
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.prompt).toContain("Please look at this without a mention");
    expect(seen[0]?.instructions).toContain("private direct message");
    expect(seen[0]?.instructions).not.toContain("[[MEMORY:COLLECTIVE]]");

    await created.app.request(`/api/rooms/${dm.id}/messages`, {
      method: "POST",
      headers: authed(cookie),
      body: JSON.stringify({ body: "@cody should not join this DM" }),
    });
    expect(seen).toHaveLength(2);

    const collective = await json<Array<{ text: string }>>(
      await created.app.request("/api/collective-consciousness", { headers: { cookie } }),
    );
    expect(collective.some((item) => item.text.includes("secret from dm"))).toBe(false);
    const board = await json<{ columns: Array<{ cards: Array<{ title: string }> }> }>(
      await created.app.request(`/api/projects/${project.id}/board`, { headers: { cookie } }),
    );
    expect(board.columns.flatMap((column) => column.cards).some((card) => card.title === "Leaked")).toBe(false);
    const memories = await json<Array<{ text: string }>>(
      await created.app.request(`/api/agent-profiles/${mock.id}/memories`, { headers: { cookie } }),
    );
    expect(memories.some((item) => item.text.includes("Done"))).toBe(false);
  });

  it("does not run agents in a teammate DM", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set("mock", recordingAdapter(seen));
    const created = app(registry);
    const ownerCookie = await register(created.app, "owner@acme.dev", "Owner");
    const memberCookie = await register(created.app, "member@acme.dev", "Member");
    const org = await json<{ id: string; name: string; inviteCode: string }>(
      await created.app.request("/api/organizations", {
        method: "POST",
        headers: authed(ownerCookie),
        body: JSON.stringify({ name: "Acme Studio" }),
      }),
    );
    await created.app.request("/api/organizations/join", {
      method: "POST",
      headers: authed(memberCookie),
      body: JSON.stringify({ name: "acme studio", code: org.inviteCode }),
    });
    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: authed(ownerCookie, org.id),
      body: JSON.stringify({ name: "Mock", handle: "mock", provider: "mock" }),
    });
    const members = await json<Array<{ userId: string; displayName: string }>>(
      await created.app.request(`/api/organizations/${org.id}/members`, { headers: authed(ownerCookie, org.id) }),
    );
    const member = members.find((item) => item.displayName === "Member");
    const dm = await json<{ id: string; title: string }>(
      await created.app.request("/api/dms", {
        method: "POST",
        headers: authed(ownerCookie, org.id),
        body: JSON.stringify({ peerKind: "user", peerId: member?.userId }),
      }),
    );
    expect(dm.title).toBe("Member");
    await created.app.request(`/api/rooms/${dm.id}/messages`, {
      method: "POST",
      headers: authed(ownerCookie, org.id),
      body: JSON.stringify({ body: "@mock please help" }),
    });
    expect(seen).toHaveLength(0);
    const memberView = await json<{ id: string; title: string }>(
      await created.app.request(`/api/rooms/${dm.id}`, { headers: authed(memberCookie, org.id) }),
    );
    expect(memberView.title).toBe("Owner");
  });

  it("hides DM content from other members and admins", async () => {
    const created = app();
    const ownerCookie = await register(created.app, "owner@acme.dev", "Owner");
    const memberCookie = await register(created.app, "member@acme.dev", "Member");
    const adminCookie = await register(created.app, "admin@acme.dev", "Admin");
    const org = await json<{ id: string; inviteCode: string }>(
      await created.app.request("/api/organizations", {
        method: "POST",
        headers: authed(ownerCookie),
        body: JSON.stringify({ name: "Acme Studio" }),
      }),
    );
    await created.app.request("/api/organizations/join", {
      method: "POST",
      headers: authed(memberCookie),
      body: JSON.stringify({ name: "acme studio", code: org.inviteCode }),
    });
    await created.app.request("/api/organizations/join", {
      method: "POST",
      headers: authed(adminCookie),
      body: JSON.stringify({ name: "acme studio", code: org.inviteCode }),
    });
    await created.store.addOrganizationMember(org.id, (await json<{ user: { id: string } }>(await created.app.request("/api/auth/me", { headers: { cookie: adminCookie } }))).user.id, "admin");

    const agent = await json<{ id: string }>(
      await created.app.request("/api/agent-profiles", {
        method: "POST",
        headers: authed(ownerCookie, org.id),
        body: JSON.stringify({ name: "Mock", handle: "mock", provider: "mock" }),
      }),
    );
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: authed(ownerCookie, org.id),
        body: JSON.stringify({ name: "Shared" }),
      }),
    );
    const dm = await json<{ id: string }>(
      await created.app.request("/api/dms", {
        method: "POST",
        headers: authed(ownerCookie, org.id),
        body: JSON.stringify({ peerKind: "agent", peerId: agent.id }),
      }),
    );
    const posted = await json<{ id: string }>(
      await created.app.request(`/api/rooms/${dm.id}/messages`, {
        method: "POST",
        headers: authed(ownerCookie, org.id),
        body: JSON.stringify({ body: "private owner note" }),
      }),
    );
    await created.app.request(`/api/messages/${posted.id}/save`, {
      method: "POST",
      headers: authed(ownerCookie, org.id),
    });
    const upload = new FormData();
    upload.set("roomId", dm.id);
    upload.set("file", new File([Buffer.from("secret-bytes")], "secret.txt", { type: "text/plain" }));
    const attachment = await json<{ id: string }>(
      await created.app.request("/api/uploads", {
        method: "POST",
        headers: { cookie: ownerCookie, "x-viocode-org": org.id },
        body: upload,
      }),
    );

    for (const cookie of [memberCookie, adminCookie]) {
      const headers = authed(cookie, org.id);
      expect((await created.app.request(`/api/rooms/${dm.id}`, { headers })).status).toBe(404);
      expect((await created.app.request(`/api/rooms/${dm.id}/messages`, { headers })).status).toBe(404);
      expect(
        (
          await created.app.request(`/api/rooms/${dm.id}/messages`, {
            method: "POST",
            headers,
            body: JSON.stringify({ body: " intrusion" }),
          })
        ).status,
      ).toBe(404);
      expect((await created.app.request(`/api/messages/${posted.id}/thread`, { headers })).status).toBe(404);
      expect(
        (
          await created.app.request(`/api/messages/${posted.id}/reactions`, {
            method: "POST",
            headers,
            body: JSON.stringify({ emoji: "👍" }),
          })
        ).status,
      ).toBe(404);
      expect((await created.app.request(`/api/messages/${posted.id}/save`, { method: "POST", headers })).status).toBe(404);
      expect((await created.app.request(`/api/uploads/${attachment.id}`, { headers })).status).toBe(404);
      const listed = await json<Array<{ id: string }>>(await created.app.request("/api/dms", { headers }));
      expect(listed.map((room) => room.id)).not.toContain(dm.id);
      const rooms = await json<Array<{ id: string }>>(
        await created.app.request(`/api/rooms?projectId=${project.id}`, { headers }),
      );
      expect(rooms.map((room) => room.id)).not.toContain(dm.id);
      const saved = await json<Array<{ roomId: string }>>(await created.app.request("/api/saved-messages", { headers }));
      expect(saved.map((item) => item.roomId)).not.toContain(dm.id);
      const runs = await json<Array<{ roomId: string }>>(await created.app.request("/api/agent-runs/active", { headers }));
      expect(runs.map((run) => run.roomId)).not.toContain(dm.id);
    }

    const ownerSaved = await json<Array<{ roomId: string; body: string }>>(
      await created.app.request("/api/saved-messages", { headers: authed(ownerCookie, org.id) }),
    );
    expect(ownerSaved.some((item) => item.roomId === dm.id && item.body.includes("private owner note"))).toBe(true);
  });

  it("rejects a websocket subscription from a non-participant", async () => {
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
    await created.app.request("/api/organizations/join", {
      method: "POST",
      headers: authed(memberCookie),
      body: JSON.stringify({ name: "acme studio", code: org.inviteCode }),
    });
    const agent = await json<{ id: string }>(
      await created.app.request("/api/agent-profiles", {
        method: "POST",
        headers: authed(ownerCookie, org.id),
        body: JSON.stringify({ name: "Mock", handle: "mock", provider: "mock" }),
      }),
    );
    const dm = await json<{ id: string }>(
      await created.app.request("/api/dms", {
        method: "POST",
        headers: authed(ownerCookie, org.id),
        body: JSON.stringify({ peerKind: "agent", peerId: agent.id }),
      }),
    );
    const server = await listen(created);
    try {
      const outsider = new WebSocket(`ws://127.0.0.1:${server.port}/ws?roomId=${dm.id}`, {
        headers: { cookie: memberCookie },
      });
      const closed = await new Promise<{ code: number }>((resolve, reject) => {
        outsider.on("close", (code) => resolve({ code }));
        outsider.on("error", reject);
        outsider.on("message", () => reject(new Error("outsider received a DM frame")));
      });
      expect(closed.code).toBe(1008);

      const owner = new WebSocket(`ws://127.0.0.1:${server.port}/ws?roomId=${dm.id}`, {
        headers: { cookie: ownerCookie },
      });
      const ready = await new Promise<{ type?: string }>((resolve, reject) => {
        owner.on("message", (data) => resolve(JSON.parse(String(data)) as { type?: string }));
        owner.on("error", reject);
        owner.on("close", (code, reason) => reject(new Error(`owner socket closed ${code} ${reason.toString()}`)));
      });
      expect(ready.type).toBe("ready");
      owner.close();
    } finally {
      await server.close();
    }
  });

  it("keeps channel mention routing", async () => {
    const seen: AgentRunInput[] = [];
    const registry = createRegistry();
    registry.set("mock", recordingAdapter(seen));
    const created = app(registry);
    const cookie = await register(created.app, "ada@acme.dev", "Ada");
    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: authed(cookie),
      body: JSON.stringify({ name: "Mock", handle: "mock", provider: "mock" }),
    });
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: authed(cookie),
        body: JSON.stringify({ name: "Board" }),
      }),
    );
    const channel = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: authed(cookie),
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "general" }),
      }),
    );
    await created.app.request(`/api/rooms/${channel.id}/messages`, {
      method: "POST",
      headers: authed(cookie),
      body: JSON.stringify({ body: "no mention here" }),
    });
    expect(seen).toHaveLength(0);
    await created.app.request(`/api/rooms/${channel.id}/messages`, {
      method: "POST",
      headers: authed(cookie),
      body: JSON.stringify({ body: "@mock hello" }),
    });
    expect(seen).toHaveLength(1);
  });
});
