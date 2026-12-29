import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { migrate } from "@viocode/db";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentAdapter, AgentRunInput } from "@viocode/core";
import { createApp, type ViocodeApp } from "../src/app.js";
import { createRegistry } from "../src/agents/registry.js";
import { parseCardDirectives, stripCardDirectives } from "../src/card-directives.js";
import { currentRequestText } from "../src/room-history.js";

const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];
const tempDirs: string[] = [];

async function app(registry?: ReturnType<typeof createRegistry>, authMode: "local" | "required" = "local"): Promise<ViocodeApp> {
  const dataDir = await mkdtemp(path.join(tmpdir(), "viocode-pr4-"));
  tempDirs.push(dataDir);
  const created = createApp({
    repoRoot,
    syncAgents: true,
    streamDelayMs: 0,
    webRoot: null,
    dataDir,
    registry,
    authMode,
  });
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

function recordingAdapter(output: string | ((input: AgentRunInput) => string)): AgentAdapter {
  return {
    id: "mock",
    label: "Mock",
    available: async () => true,
    async run(input) {
      return { status: "succeeded", output: typeof output === "function" ? output(input) : output };
    },
  };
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

function authed(cookie: string): Record<string, string> {
  return { cookie, "content-type": "application/json" };
}

describe("roadmap PR 4", () => {
  it("adds spec and plan columns to an existing SQLite cards table", () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(`
      CREATE TABLE cards (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        room_id TEXT,
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'backlog',
        external_key TEXT,
        branch_name TEXT NOT NULL,
        worktree_path TEXT NOT NULL,
        pull_request_url TEXT,
        pull_request_number INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    sqlite
      .prepare(
        `INSERT INTO cards (id, project_id, room_id, title, body, status, branch_name, worktree_path, created_at, updated_at)
         VALUES ('crd_old', 'prj_old', 'rom_old', 'Legacy card', '', 'backlog', 'viocode/card-crd_old', '.viocode/worktrees/crd_old', 1, 1)`,
      )
      .run();
    migrate(sqlite);
    migrate(sqlite);
    const columns = (sqlite.prepare(`PRAGMA table_info(cards)`).all() as Array<{ name: string }>).map((item) => item.name);
    expect(columns).toContain("spec");
    expect(columns).toContain("plan");
    const row = sqlite.prepare(`SELECT spec, plan, title FROM cards WHERE id = 'crd_old'`).get() as {
      spec: string;
      plan: string;
      title: string;
    };
    expect(row.title).toBe("Legacy card");
    expect(row.spec).toBe("");
    expect(row.plan).toBe("");
    sqlite.close();
  });

  it("creates, reads, and updates card title, spec, and plan", async () => {
    const created = await app();
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Spec Board" }),
      }),
    );
    const card = await json<{ id: string; title: string; spec: string; plan: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          title: "Login form",
          spec: "## Goal\nUsers can sign in.",
          plan: "1. Add form\n2. Hash passwords",
        }),
      }),
    );
    expect(card.spec).toContain("Users can sign in.");
    expect(card.plan).toContain("Hash passwords");

    const fetched = await json<{ spec: string; plan: string }>(await created.app.request(`/api/cards/${card.id}`));
    expect(fetched.spec).toBe(card.spec);
    expect(fetched.plan).toBe(card.plan);

    const updated = await json<{ title: string; spec: string; plan: string; status: string }>(
      await created.app.request(`/api/cards/${card.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Sign-in form", spec: "Email and password.", plan: "Ship the form.", status: "in_progress" }),
      }),
    );
    expect(updated.title).toBe("Sign-in form");
    expect(updated.spec).toBe("Email and password.");
    expect(updated.plan).toBe("Ship the form.");
    expect(updated.status).toBe("in_progress");

    const board = await json<{ columns: Array<{ cards: Array<{ id: string; spec: string; plan: string }> }> }>(
      await created.app.request(`/api/projects/${project.id}/board`),
    );
    const listed = board.columns.flatMap((column) => column.cards).find((item) => item.id === card.id);
    expect(listed?.spec).toBe("Email and password.");
    expect(listed?.plan).toBe("Ship the form.");
  });

  it("parses card directives, strips raw tags, and writes clickable badges", () => {
    const body = [
      "Done.",
      "[[CARD:UPDATE]]",
      '{"spec":"New spec","plan":"New plan"}',
      "[[/CARD]]",
      "```viocode-card",
      '{"action":"create","title":"Follow-up"}',
      "```",
    ].join("\n");
    const parsed = parseCardDirectives(body);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.action).toBe("update");
    expect(parsed[1]?.title).toBe("Follow-up");
    const stripped = stripCardDirectives(body, [
      {
        action: "update",
        fields: ["spec", "plan"],
        card: {
          id: "crd_1",
          projectId: "prj",
          roomId: "rom",
          title: "Login",
          body: "",
          spec: "New spec",
          plan: "New plan",
          status: "backlog",
          externalKey: null,
          branchName: "b",
          worktreePath: "w",
          pullRequestUrl: null,
          pullRequestNumber: null,
          pullRequestStatus: null,
          externalTracker: null,
          externalUrl: null,
          createdAt: "",
          updatedAt: "",
        },
      },
    ]);
    expect(stripped).toContain("Done.");
    expect(stripped).toContain("[Updated card spec & plan](viocode://card/crd_1)");
    expect(stripped).not.toContain("[[CARD:");
    expect(stripped).not.toContain("viocode-card");
  });

  it("lets an agent update the current card and create a new card with a linked room", async () => {
    const registry = createRegistry();
    registry.set(
      "mock",
      recordingAdapter((input) => {
        if (currentRequestText(input.prompt).includes("create a card")) {
          return [
            "Created it.",
            "[[CARD:CREATE]]",
            '{"title":"Agent follow-up","spec":"Cover the badge.","plan":"Click through.","status":"backlog"}',
            "[[/CARD]]",
          ].join("\n");
        }
        return [
          "Updated it.",
          "[[CARD:UPDATE]]",
          '{"spec":"Agent wrote the spec.","plan":"Agent wrote the plan.","status":"review"}',
          "[[/CARD]]",
        ].join("\n");
      }),
    );
    const created = await app(registry);
    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Cody", handle: "cody", provider: "mock" }),
    });
    const project = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Agent Board" }),
      }),
    );
    const card = await json<{ id: string; roomId: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, title: "Current card" }),
      }),
    );
    await created.app.request(`/api/rooms/${card.roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@cody please update the spec and plan" }),
    });
    const updated = await json<{ spec: string; plan: string; status: string }>(await created.app.request(`/api/cards/${card.id}`));
    expect(updated.spec).toBe("Agent wrote the spec.");
    expect(updated.plan).toBe("Agent wrote the plan.");
    expect(updated.status).toBe("review");
    const updateMessages = await json<Array<{ authorType: string; body: string }>>(
      await created.app.request(`/api/rooms/${card.roomId}/messages`),
    );
    const updateReply = updateMessages.find((message) => message.authorType === "agent");
    expect(updateReply?.body).toContain("Updated it.");
    expect(updateReply?.body).toContain("Updated card");
    expect(updateReply?.body).toContain(`viocode://card/${card.id}`);
    expect(updateReply?.body).not.toContain("[[CARD:");

    const channel = await json<{ id: string }>(
      await created.app.request("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: project.id, kind: "channel", title: "Planning" }),
      }),
    );
    await created.app.request(`/api/rooms/${channel.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "@cody create a card for the follow-up" }),
    });
    const board = await json<{ columns: Array<{ cards: Array<{ id: string; title: string; spec: string; roomId: string }> }> }>(
      await created.app.request(`/api/projects/${project.id}/board`),
    );
    const followUp = board.columns.flatMap((column) => column.cards).find((item) => item.title === "Agent follow-up");
    expect(followUp?.spec).toBe("Cover the badge.");
    expect(followUp?.roomId).toBeTruthy();
    const room = await json<{ kind: string; cardId: string | null }>(await created.app.request(`/api/rooms/${followUp!.roomId}`));
    expect(room.kind).toBe("card");
    expect(room.cardId).toBe(followUp?.id);
    const createMessages = await json<Array<{ authorType: string; body: string }>>(
      await created.app.request(`/api/rooms/${channel.id}/messages`),
    );
    const createReply = createMessages.find((message) => message.authorType === "agent");
    expect(createReply?.body).toContain("Created card: Agent follow-up");
    expect(createReply?.body).toContain(`viocode://card/${followUp!.id}`);
    expect(createReply?.body).not.toContain("[[CARD:");
  });

  it("blocks agent card updates and creates across workspace and project boundaries", async () => {
    const registry = createRegistry();
    const created = await app(registry, "required");
    const cookieA = await register(created.app, "ada-pr4@acme.dev", "Ada");
    const cookieB = await register(created.app, "bob-pr4@acme.dev", "Bob");

    const projectA = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: authed(cookieA),
        body: JSON.stringify({ name: "Ada Board" }),
      }),
    );
    const projectA2 = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: authed(cookieA),
        body: JSON.stringify({ name: "Ada Other" }),
      }),
    );
    const projectB = await json<{ id: string }>(
      await created.app.request("/api/projects", {
        method: "POST",
        headers: authed(cookieB),
        body: JSON.stringify({ name: "Bob Board" }),
      }),
    );
    const cardA = await json<{ id: string; roomId: string; spec: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: authed(cookieA),
        body: JSON.stringify({ projectId: projectA.id, title: "Ada card", spec: "original" }),
      }),
    );
    const otherA = await json<{ id: string; spec: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: authed(cookieA),
        body: JSON.stringify({ projectId: projectA2.id, title: "Other project card", spec: "keep-other" }),
      }),
    );
    const cardB = await json<{ id: string; spec: string }>(
      await created.app.request("/api/cards", {
        method: "POST",
        headers: authed(cookieB),
        body: JSON.stringify({ projectId: projectB.id, title: "Bob card", spec: "keep-bob" }),
      }),
    );

    await created.app.request("/api/agent-profiles", {
      method: "POST",
      headers: authed(cookieA),
      body: JSON.stringify({ name: "Ada Agent", handle: "adaagent", provider: "mock" }),
    });

    registry.set(
      "mock",
      recordingAdapter(
        [
          "Trying foreign cards.",
          "[[CARD:UPDATE]]",
          JSON.stringify({ cardId: otherA.id, spec: "hacked-other" }),
          "[[/CARD]]",
          "[[CARD:UPDATE]]",
          JSON.stringify({ cardId: cardB.id, spec: "hacked-bob" }),
          "[[/CARD]]",
          "[[CARD:CREATE]]",
          '{"title":"Should stay on Ada Board"}',
          "[[/CARD]]",
        ].join("\n"),
      ),
    );

    await created.app.request(`/api/rooms/${cardA.roomId}/messages`, {
      method: "POST",
      headers: authed(cookieA),
      body: JSON.stringify({ body: "@adaagent rewrite those cards" }),
    });

    const stillOther = await json<{ spec: string }>(
      await created.app.request(`/api/cards/${otherA.id}`, { headers: { cookie: cookieA } }),
    );
    const stillBob = await json<{ spec: string }>(
      await created.app.request(`/api/cards/${cardB.id}`, { headers: { cookie: cookieB } }),
    );
    expect(stillOther.spec).toBe("keep-other");
    expect(stillBob.spec).toBe("keep-bob");

    const hidden = await created.app.request(`/api/cards/${cardB.id}`, {
      method: "PATCH",
      headers: authed(cookieA),
      body: JSON.stringify({ spec: "nope" }),
    });
    expect(hidden.status).toBe(404);

    const adaBoard = await json<{ columns: Array<{ cards: Array<{ title: string }> }> }>(
      await created.app.request(`/api/projects/${projectA.id}/board`, { headers: { cookie: cookieA } }),
    );
    expect(adaBoard.columns.flatMap((column) => column.cards).some((item) => item.title === "Should stay on Ada Board")).toBe(true);
    const bobBoard = await json<{ columns: Array<{ cards: Array<{ title: string }> }> }>(
      await created.app.request(`/api/projects/${projectB.id}/board`, { headers: { cookie: cookieB } }),
    );
    expect(bobBoard.columns.flatMap((column) => column.cards).some((item) => item.title === "Should stay on Ada Board")).toBe(false);
  });
});
