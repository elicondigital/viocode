import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { PRE_PR6_POSTGRES_SQL, PRE_PR6_SQLITE_SQL } from "../../../packages/db/test/legacy-schema.js";
import { createApp, createConfiguredApp, type ViocodeApp } from "../src/app.js";
import { hashPassword } from "../src/auth.js";

const repoRoot = path.resolve(".");
const POSTGRES_URL = process.env.VIOCODE_TEST_POSTGRES_URL ?? "postgres://viocode:viocode@127.0.0.1:5432/viocode";
const apps: ViocodeApp[] = [];
const tempDirs: string[] = [];
const createdDatabases: string[] = [];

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

async function postgresAvailable(): Promise<boolean> {
  const sql = postgres(POSTGRES_URL, { max: 1, connect_timeout: 3 });
  try {
    await sql`SELECT 1`;
    return true;
  } catch {
    return false;
  } finally {
    await sql.end({ timeout: 1 }).catch(() => undefined);
  }
}

function ownerPassword(): { hash: string; salt: string } {
  return hashPassword("password1");
}

describe("legacy upgrade visibility", () => {
  it("lets the owning user see pre-PR-6 sqlite projects, rooms, boards, and agents", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "viocode-upgrade-api-"));
    tempDirs.push(dir);
    const filename = path.join(dir, "legacy.sqlite");
    const password = ownerPassword();
    const sqlite = new Database(filename);
    sqlite.exec(PRE_PR6_SQLITE_SQL);
    const now = Date.now();
    sqlite
      .prepare(
        `INSERT INTO users (id, email, handle, display_name, password_hash, password_salt, role, created_at, updated_at)
         VALUES ('usr_owner', 'ada@acme.dev', 'ada', 'Ada', ?, ?, 'owner', ?, ?)`,
      )
      .run(password.hash, password.salt, now, now);
    sqlite
      .prepare(
        `INSERT INTO projects (id, organization_id, name, slug, description, issue_tracker, created_at, updated_at)
         VALUES ('prj_legacy', NULL, 'Legacy Board', 'legacy-board', 'pre-tenancy project', 'native', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO rooms (id, project_id, kind, title, participant_ids, created_at, updated_at)
         VALUES ('rom_legacy', 'prj_legacy', 'channel', 'Engineering', '[]', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO cards (id, project_id, room_id, title, body, status, branch_name, worktree_path, created_at, updated_at)
         VALUES ('crd_legacy', 'prj_legacy', 'rom_legacy', 'Keep me', 'old card', 'backlog', 'viocode/card-crd_legacy', '/tmp/wt', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO agents (id, name, handle, provider, instructions, created_at, updated_at)
         VALUES ('agt_legacy', 'Mock', 'mock', 'mock', 'legacy agent', ?, ?)`,
      )
      .run(now, now);
    sqlite.close();

    const created = createApp({
      repoRoot,
      databaseFile: filename,
      dataDir: dir,
      syncAgents: false,
      streamDelayMs: 0,
      webRoot: null,
      authMode: "required",
      materializeWorktrees: false,
    });
    apps.push(created);
    await created.seed();

    const login = await created.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@acme.dev", password: "password1" }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie") ?? "";

    const cookieHeader = cookie.split(";")[0] ?? cookie;
    const me = await created.app.request("/api/auth/me", { headers: { cookie: cookieHeader } });
    expect(me.status).toBe(200);
    const orgs = await json<Array<{ id: string }>>(
      await created.app.request("/api/organizations", { headers: { cookie: cookieHeader } }),
    );
    expect(orgs.length).toBeGreaterThan(0);

    const projects = await json<Array<{ id: string; name: string }>>(
      await created.app.request("/api/projects", { headers: { cookie: cookieHeader } }),
    );
    expect(projects.map((project) => project.id)).toContain("prj_legacy");

    const rooms = await json<Array<{ id: string; title: string }>>(
      await created.app.request("/api/rooms?projectId=prj_legacy", { headers: { cookie: cookieHeader } }),
    );
    expect(rooms.map((room) => room.id)).toContain("rom_legacy");

    const board = await json<{ columns: Array<{ cards: Array<{ id: string; title: string }> }> }>(
      await created.app.request("/api/projects/prj_legacy/board", { headers: { cookie: cookieHeader } }),
    );
    expect(board.columns.flatMap((column) => column.cards).map((card) => card.id)).toContain("crd_legacy");

    const agents = await json<Array<{ id: string; handle: string }>>(
      await created.app.request("/api/agent-profiles", { headers: { cookie: cookieHeader } }),
    );
    expect(agents.map((agent) => agent.handle)).toContain("mock");
  });

  it("lets the owning user see pre-PR-6 postgres projects, rooms, boards, and agents", async () => {
    if (!(await postgresAvailable())) {
      console.warn("Skipping Postgres visibility test: no Postgres at", POSTGRES_URL);
      return;
    }
    const name = `viocode_upgrade_api_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
    const admin = postgres(POSTGRES_URL, { max: 1 });
    try {
      await admin.unsafe(`CREATE DATABASE ${name}`);
    } finally {
      await admin.end({ timeout: 5 });
    }
    createdDatabases.push(name);
    const url = POSTGRES_URL.replace(/\/[^/]+$/, `/${name}`);
    const password = ownerPassword();
    const sql = postgres(url, { max: 1 });
    try {
      await sql.unsafe(PRE_PR6_POSTGRES_SQL);
      await sql`
        INSERT INTO users (id, email, handle, display_name, password_hash, password_salt, role, created_at, updated_at)
        VALUES ('usr_owner', 'ada@acme.dev', 'ada', 'Ada', ${password.hash}, ${password.salt}, 'owner', NOW(), NOW())
      `;
      await sql`
        INSERT INTO projects (id, organization_id, name, slug, description, issue_tracker, created_at, updated_at)
        VALUES ('prj_legacy', NULL, 'Legacy Board', 'legacy-board', 'pre-tenancy project', 'native', NOW(), NOW())
      `;
      await sql`
        INSERT INTO rooms (id, project_id, kind, title, participant_ids, created_at, updated_at)
        VALUES ('rom_legacy', 'prj_legacy', 'channel', 'Engineering', '[]'::jsonb, NOW(), NOW())
      `;
      await sql`
        INSERT INTO cards (id, project_id, room_id, title, body, status, branch_name, worktree_path, created_at, updated_at)
        VALUES ('crd_legacy', 'prj_legacy', 'rom_legacy', 'Keep me', 'old card', 'backlog', 'viocode/card-crd_legacy', '/tmp/wt', NOW(), NOW())
      `;
      await sql`
        INSERT INTO agents (id, name, handle, provider, instructions, created_at, updated_at)
        VALUES ('agt_legacy', 'Mock', 'mock', 'mock', 'legacy agent', NOW(), NOW())
      `;
    } finally {
      await sql.end({ timeout: 5 });
    }

    const dir = await mkdtemp(path.join(tmpdir(), "viocode-upgrade-pg-"));
    tempDirs.push(dir);
    const created = await createConfiguredApp({
      repoRoot,
      databaseUrl: url,
      dataDir: dir,
      syncAgents: false,
      streamDelayMs: 0,
      webRoot: null,
      authMode: "required",
      materializeWorktrees: false,
    });
    apps.push(created);
    await created.seed();

    const login = await created.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@acme.dev", password: "password1" }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie") ?? "";

    const cookieHeader = cookie.split(";")[0] ?? cookie;
    const me = await created.app.request("/api/auth/me", { headers: { cookie: cookieHeader } });
    expect(me.status).toBe(200);
    const orgs = await json<Array<{ id: string }>>(
      await created.app.request("/api/organizations", { headers: { cookie: cookieHeader } }),
    );
    expect(orgs.length).toBeGreaterThan(0);

    const projects = await json<Array<{ id: string }>>(
      await created.app.request("/api/projects", { headers: { cookie: cookieHeader } }),
    );
    expect(projects.map((project) => project.id)).toContain("prj_legacy");

    const rooms = await json<Array<{ id: string }>>(
      await created.app.request("/api/rooms?projectId=prj_legacy", { headers: { cookie: cookieHeader } }),
    );
    expect(rooms.map((room) => room.id)).toContain("rom_legacy");

    const board = await json<{ columns: Array<{ cards: Array<{ id: string }> }> }>(
      await created.app.request("/api/projects/prj_legacy/board", { headers: { cookie: cookieHeader } }),
    );
    expect(board.columns.flatMap((column) => column.cards).map((card) => card.id)).toContain("crd_legacy");

    const agents = await json<Array<{ handle: string }>>(
      await created.app.request("/api/agent-profiles", { headers: { cookie: cookieHeader } }),
    );
    expect(agents.map((agent) => agent.handle)).toContain("mock");
  });
});
