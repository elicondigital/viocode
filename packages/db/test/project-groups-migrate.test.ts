import Database from "better-sqlite3";
import postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { migrate } from "../src/migrate.js";
import { migratePostgres } from "../src/migrate.postgres.js";
import { SCHEMA_MIGRATION_IDS } from "../src/schema-migrations.js";

const POSTGRES_URL = process.env.VIOCODE_TEST_POSTGRES_URL ?? "postgres://viocode:viocode@127.0.0.1:5432/viocode";
const createdDatabases: string[] = [];

afterEach(async () => {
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

describe("project group migration", () => {
  it("adds groups to an existing SQLite database and keeps projects ungrouped", () => {
    const sqlite = new Database(":memory:");
    migrate(sqlite);
    sqlite.prepare(`DELETE FROM schema_migrations WHERE id = '010_project_groups'`).run();
    sqlite.exec(`DROP TABLE IF EXISTS project_groups`);
    const columns = sqlite.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name: string }>;
    expect(columns.map((column) => column.name)).toContain("group_id");
    const now = Date.now();
    sqlite
      .prepare(
        `INSERT INTO projects (id, organization_id, name, slug, description, issue_tracker, created_at, updated_at)
         VALUES ('prj_keep', 'org_keep', 'Keep', 'keep', '', 'native', ?, ?)`,
      )
      .run(now, now);
    migrate(sqlite);
    const tables = sqlite.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'project_groups'`).get() as
      | { name: string }
      | undefined;
    expect(tables?.name).toBe("project_groups");
    const project = sqlite.prepare(`SELECT name, group_id FROM projects WHERE id = 'prj_keep'`).get() as {
      name: string;
      group_id: string | null;
    };
    expect(project).toEqual({ name: "Keep", group_id: null });
    expect(SCHEMA_MIGRATION_IDS).toContain("010_project_groups");
    sqlite.close();
  });

  it("adds groups to an existing Postgres database", async () => {
    if (!(await postgresAvailable())) {
      console.warn("Skipping Postgres project group migration test: no Postgres at", POSTGRES_URL);
      return;
    }
    const name = `viocode_groups_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
    const admin = postgres(POSTGRES_URL, { max: 1 });
    try {
      await admin.unsafe(`CREATE DATABASE ${name}`);
    } finally {
      await admin.end({ timeout: 5 });
    }
    createdDatabases.push(name);
    const url = POSTGRES_URL.replace(/\/[^/]+$/, `/${name}`);
    const sql = postgres(url, { max: 1 });
    try {
      await migratePostgres(sql);
      await sql`DELETE FROM schema_migrations WHERE id = '010_project_groups'`;
      await sql`DROP TABLE IF EXISTS project_groups`;
      await sql`ALTER TABLE projects DROP COLUMN IF EXISTS group_id`;
      await sql`
        INSERT INTO projects (id, organization_id, name, slug, description, issue_tracker, created_at, updated_at)
        VALUES ('prj_keep', 'org_keep', 'Keep', 'keep', '', 'native', NOW(), NOW())
      `;
      await migratePostgres(sql);
      const tables = await sql<{ table_name: string }[]>`
        SELECT table_name FROM information_schema.tables WHERE table_name = 'project_groups'
      `;
      expect(tables[0]?.table_name).toBe("project_groups");
      const [project] = await sql<{ name: string; group_id: string | null }[]>`
        SELECT name, group_id FROM projects WHERE id = 'prj_keep'
      `;
      expect(project).toEqual({ name: "Keep", group_id: null });
    } finally {
      await sql.end({ timeout: 5 });
    }
  });
});
