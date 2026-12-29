import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { migrate } from "../src/migrate.js";
import { migratePostgres } from "../src/migrate.postgres.js";
import { SCHEMA_MIGRATION_IDS } from "../src/schema-migrations.js";
import { PRE_PR6_POSTGRES_SQL, PRE_PR6_SQLITE_SQL } from "./legacy-schema.js";

const POSTGRES_URL = process.env.VIOCODE_TEST_POSTGRES_URL ?? "postgres://viocode:viocode@127.0.0.1:5432/viocode";

const tempDirs: string[] = [];
const createdDatabases: string[] = [];

afterEach(async () => {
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

async function openUpgradeDatabase(): Promise<{ name: string; url: string }> {
  const name = `viocode_upgrade_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
  const admin = postgres(POSTGRES_URL, { max: 1 });
  try {
    await admin.unsafe(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end({ timeout: 5 });
  }
  createdDatabases.push(name);
  const url = POSTGRES_URL.replace(/\/[^/]+$/, `/${name}`);
  return { name, url };
}

function seedSqliteLegacy(sqlite: Database.Database): void {
  sqlite.exec(PRE_PR6_SQLITE_SQL);
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO users (id, email, handle, display_name, password_hash, password_salt, role, created_at, updated_at)
       VALUES ('usr_owner', 'ada@acme.dev', 'ada', 'Ada', 'hash', 'salt', 'owner', ?, ?)`,
    )
    .run(now, now);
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
  sqlite
    .prepare(
      `INSERT INTO agent_memories (id, agent_id, project_id, scope, text, tags, metadata, created_at, updated_at)
       VALUES ('mem_legacy', 'agt_legacy', 'prj_legacy', 'agent', 'remember this', '[]', '{}', ?, ?)`,
    )
    .run(now, now);
  sqlite.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES ('controlPlaneUrl', 'http://legacy.example', ?)`).run(now);
}

async function seedPostgresLegacy(sql: postgres.Sql): Promise<void> {
  await sql.unsafe(PRE_PR6_POSTGRES_SQL);
  await sql`
    INSERT INTO users (id, email, handle, display_name, password_hash, password_salt, role, created_at, updated_at)
    VALUES ('usr_owner', 'ada@acme.dev', 'ada', 'Ada', 'hash', 'salt', 'owner', NOW(), NOW())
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
  await sql`
    INSERT INTO agent_memories (id, agent_id, project_id, scope, text, tags, metadata, created_at, updated_at)
    VALUES ('mem_legacy', 'agt_legacy', 'prj_legacy', 'agent', 'remember this', '[]'::jsonb, '{}'::jsonb, NOW(), NOW())
  `;
  await sql`INSERT INTO app_settings (key, value, updated_at) VALUES ('controlPlaneUrl', 'http://legacy.example', NOW())`;
}

describe("sqlite schema upgrade", () => {
  it("upgrades a pre-PR-6 database and keeps owner data visible", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "viocode-sqlite-upgrade-"));
    tempDirs.push(dir);
    const filename = path.join(dir, "legacy.sqlite");
    const sqlite = new Database(filename);
    seedSqliteLegacy(sqlite);

    migrate(sqlite);

    const project = sqlite.prepare(`SELECT id, name, organization_id FROM projects WHERE id = 'prj_legacy'`).get() as {
      id: string;
      name: string;
      organization_id: string | null;
    };
    expect(project.name).toBe("Legacy Board");
    expect(project.organization_id).toBeTruthy();

    const agent = sqlite.prepare(`SELECT handle, organization_id, avatar_url FROM agents WHERE id = 'agt_legacy'`).get() as {
      handle: string;
      organization_id: string | null;
      avatar_url: string | null;
    };
    expect(agent.handle).toBe("mock");
    expect(agent.organization_id).toBe(project.organization_id);

    const room = sqlite.prepare(`SELECT title, working_dir FROM rooms WHERE id = 'rom_legacy'`).get() as {
      title: string;
      working_dir: string | null;
    };
    expect(room.title).toBe("Engineering");

    const card = sqlite.prepare(`SELECT title, spec, plan, review_ready FROM cards WHERE id = 'crd_legacy'`).get() as {
      title: string;
      spec: string;
      plan: string;
      review_ready: number;
    };
    expect(card).toMatchObject({ title: "Keep me", spec: "", plan: "", review_ready: 0 });

    const memory = sqlite.prepare(`SELECT text, organization_id, tier FROM agent_memories WHERE id = 'mem_legacy'`).get() as {
      text: string;
      organization_id: string | null;
      tier: string;
    };
    expect(memory.text).toBe("remember this");
    expect(memory.organization_id).toBe(project.organization_id);
    expect(memory.tier).toBe("memory");

    const visible = sqlite
      .prepare(`SELECT id FROM projects WHERE organization_id = ?`)
      .all(project.organization_id) as Array<{ id: string }>;
    expect(visible.map((row) => row.id)).toContain("prj_legacy");

    const membership = sqlite
      .prepare(`SELECT role FROM organization_members WHERE user_id = 'usr_owner' AND organization_id = ?`)
      .get(project.organization_id) as { role: string } | undefined;
    expect(membership?.role).toBe("owner");

    const columns = sqlite.prepare(`PRAGMA table_info(rooms)`).all() as Array<{ name: string }>;
    expect(columns.map((column) => column.name)).toContain("working_dir");
    expect(columns.map((column) => column.name)).toContain("dm_pair_key");
    expect(columns.map((column) => column.name)).toContain("organization_id");
    const dangling = sqlite
      .prepare(`SELECT name, sql FROM sqlite_master WHERE sql LIKE '%_old%'`)
      .all() as Array<{ name: string; sql: string }>;
    expect(dangling).toEqual([]);

    const applied = sqlite.prepare(`SELECT id FROM schema_migrations ORDER BY id`).all() as Array<{ id: string }>;
    expect(applied.map((row) => row.id)).toEqual([...SCHEMA_MIGRATION_IDS]);

    migrate(sqlite);
    const appliedAgain = sqlite.prepare(`SELECT id FROM schema_migrations ORDER BY id`).all() as Array<{ id: string }>;
    expect(appliedAgain).toHaveLength(SCHEMA_MIGRATION_IDS.length);
    const projectAgain = sqlite.prepare(`SELECT name, organization_id FROM projects WHERE id = 'prj_legacy'`).get() as {
      name: string;
      organization_id: string;
    };
    expect(projectAgain).toEqual({ name: "Legacy Board", organization_id: project.organization_id });
    sqlite.close();
  });

  it("repairs a user who has no organization membership", () => {
    const sqlite = new Database(":memory:");
    migrate(sqlite);
    const now = Date.now();
    sqlite
      .prepare(
        `INSERT INTO users (id, email, handle, display_name, password_hash, password_salt, role, created_at, updated_at)
         VALUES ('usr_orphan', 'orphan@acme.dev', 'orphan', 'Orphan', 'hash', 'salt', 'member', ?, ?)`,
      )
      .run(now, now);
    sqlite.prepare(`DELETE FROM schema_migrations WHERE id = '006_repair_memberships'`).run();
    migrate(sqlite);
    const membership = sqlite
      .prepare(`SELECT role FROM organization_members WHERE user_id = 'usr_orphan'`)
      .get() as { role: string } | undefined;
    expect(membership?.role).toBe("owner");
    const user = sqlite.prepare(`SELECT active_organization_id FROM users WHERE id = 'usr_orphan'`).get() as {
      active_organization_id: string | null;
    };
    expect(user.active_organization_id).toBeTruthy();
    sqlite.close();
  });

  it("copies existing project and room paths onto the owner", () => {
    const sqlite = new Database(":memory:");
    migrate(sqlite);
    const now = Date.now();
    sqlite
      .prepare(
        `INSERT INTO users (id, email, handle, display_name, password_hash, password_salt, role, created_at, updated_at)
         VALUES ('usr_owner', 'ada@acme.dev', 'ada', 'Ada', 'hash', 'salt', 'owner', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO projects (id, organization_id, name, slug, description, repo_root, issue_tracker, created_at, updated_at)
         VALUES ('prj_paths', NULL, 'Paths', 'paths', '', '/Users/ada/Projects/app', 'native', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO rooms (id, project_id, kind, title, participant_ids, working_dir, created_at, updated_at)
         VALUES ('rom_paths', 'prj_paths', 'channel', 'Dev', '[]', '/Users/ada/Projects/app/room', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(`INSERT INTO project_members (id, project_id, user_id, role, created_at) VALUES ('pmb_paths', 'prj_paths', 'usr_owner', 'owner', ?)`)
      .run(now);
    sqlite.prepare(`DELETE FROM schema_migrations WHERE id = '007_user_local_paths'`).run();
    sqlite.prepare(`DELETE FROM user_project_paths`).run();
    sqlite.prepare(`DELETE FROM user_room_paths`).run();
    migrate(sqlite);
    const projectPath = sqlite.prepare(`SELECT local_path FROM user_project_paths WHERE user_id = 'usr_owner' AND project_id = 'prj_paths'`).get() as
      | { local_path: string }
      | undefined;
    const roomPath = sqlite.prepare(`SELECT local_path FROM user_room_paths WHERE user_id = 'usr_owner' AND room_id = 'rom_paths'`).get() as
      | { local_path: string }
      | undefined;
    expect(projectPath?.local_path).toBe("/Users/ada/Projects/app");
    expect(roomPath?.local_path).toBe("/Users/ada/Projects/app/room");
    sqlite.close();
  });

  it("treats a second migrate on a fresh database as a no-op", () => {
    const sqlite = new Database(":memory:");
    migrate(sqlite);
    const first = sqlite.prepare(`SELECT id, applied_at FROM schema_migrations ORDER BY id`).all();
    migrate(sqlite);
    const second = sqlite.prepare(`SELECT id, applied_at FROM schema_migrations ORDER BY id`).all();
    expect(second).toEqual(first);
    sqlite.close();
  });
});

describe("postgres schema upgrade", () => {
  it("upgrades a pre-PR-6 database and keeps owner data visible", async () => {
    if (!(await postgresAvailable())) {
      console.warn("Skipping Postgres upgrade test: no Postgres at", POSTGRES_URL);
      return;
    }
    const { url } = await openUpgradeDatabase();
    const sql = postgres(url, { max: 1 });
    try {
      await seedPostgresLegacy(sql);
      await migratePostgres(sql);

      const [project] = await sql<{ id: string; name: string; organization_id: string | null }[]>`
        SELECT id, name, organization_id FROM projects WHERE id = 'prj_legacy'
      `;
      expect(project?.name).toBe("Legacy Board");
      expect(project?.organization_id).toBeTruthy();

      const [agent] = await sql<{ handle: string; organization_id: string | null }[]>`
        SELECT handle, organization_id FROM agents WHERE id = 'agt_legacy'
      `;
      expect(agent?.handle).toBe("mock");
      expect(agent?.organization_id).toBe(project?.organization_id);

      const [room] = await sql<{ title: string; working_dir: string | null }[]>`
        SELECT title, working_dir FROM rooms WHERE id = 'rom_legacy'
      `;
      expect(room?.title).toBe("Engineering");

      const [card] = await sql<{ title: string; spec: string; plan: string; review_ready: boolean }[]>`
        SELECT title, spec, plan, review_ready FROM cards WHERE id = 'crd_legacy'
      `;
      expect(card).toMatchObject({ title: "Keep me", spec: "", plan: "", review_ready: false });

      const [memory] = await sql<{ text: string; organization_id: string | null; tier: string }[]>`
        SELECT text, organization_id, tier FROM agent_memories WHERE id = 'mem_legacy'
      `;
      expect(memory?.text).toBe("remember this");
      expect(memory?.organization_id).toBe(project?.organization_id);
      expect(memory?.tier).toBe("memory");

      const visible = await sql<{ id: string }[]>`
        SELECT id FROM projects WHERE organization_id = ${project?.organization_id ?? ""}
      `;
      expect(visible.map((row) => row.id)).toContain("prj_legacy");

      const [membership] = await sql<{ role: string }[]>`
        SELECT role FROM organization_members WHERE user_id = 'usr_owner' AND organization_id = ${project?.organization_id ?? ""}
      `;
      expect(membership?.role).toBe("owner");

      const columns = await sql<{ column_name: string }[]>`
        SELECT column_name FROM information_schema.columns
        WHERE table_name = 'agent_memories' AND column_name IN ('organization_id', 'tier')
      `;
      expect(columns.map((column) => column.column_name).sort()).toEqual(["organization_id", "tier"]);

      const applied = await sql<{ id: string }[]>`SELECT id FROM schema_migrations ORDER BY id`;
      expect(applied.map((row) => row.id)).toEqual([...SCHEMA_MIGRATION_IDS]);

      await migratePostgres(sql);
      const appliedAgain = await sql<{ id: string }[]>`SELECT id FROM schema_migrations ORDER BY id`;
      expect(appliedAgain).toHaveLength(SCHEMA_MIGRATION_IDS.length);
      const [projectAgain] = await sql<{ name: string; organization_id: string }[]>`
        SELECT name, organization_id FROM projects WHERE id = 'prj_legacy'
      `;
      expect(projectAgain).toEqual({ name: "Legacy Board", organization_id: project?.organization_id });
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  it("repairs a user who has no organization membership", async () => {
    if (!(await postgresAvailable())) {
      console.warn("Skipping Postgres membership repair test: no Postgres at", POSTGRES_URL);
      return;
    }
    const { url } = await openUpgradeDatabase();
    const sql = postgres(url, { max: 1 });
    try {
      await migratePostgres(sql);
      await sql`
        INSERT INTO users (id, email, handle, display_name, password_hash, password_salt, role, created_at, updated_at)
        VALUES ('usr_orphan', 'orphan@acme.dev', 'orphan', 'Orphan', 'hash', 'salt', 'member', NOW(), NOW())
      `;
      await sql`DELETE FROM schema_migrations WHERE id = '006_repair_memberships'`;
      await migratePostgres(sql);
      const [membership] = await sql<{ role: string }[]>`
        SELECT role FROM organization_members WHERE user_id = 'usr_orphan'
      `;
      expect(membership?.role).toBe("owner");
      const [user] = await sql<{ active_organization_id: string | null }[]>`
        SELECT active_organization_id FROM users WHERE id = 'usr_orphan'
      `;
      expect(user?.active_organization_id).toBeTruthy();
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  it("treats a second migrate on a fresh database as a no-op", async () => {
    if (!(await postgresAvailable())) {
      console.warn("Skipping Postgres no-op test: no Postgres at", POSTGRES_URL);
      return;
    }
    const { url } = await openUpgradeDatabase();
    const sql = postgres(url, { max: 1 });
    try {
      await migratePostgres(sql);
      const first = await sql<{ id: string; applied_at: Date }[]>`SELECT id, applied_at FROM schema_migrations ORDER BY id`;
      await migratePostgres(sql);
      const second = await sql<{ id: string; applied_at: Date }[]>`SELECT id, applied_at FROM schema_migrations ORDER BY id`;
      expect(second.map((row) => row.id)).toEqual(first.map((row) => row.id));
      expect(second.map((row) => row.applied_at.toISOString())).toEqual(first.map((row) => row.applied_at.toISOString()));
    } finally {
      await sql.end({ timeout: 5 });
    }
  });
});
