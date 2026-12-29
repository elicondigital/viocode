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

describe("last activity migration", () => {
  it("backfills card and room activity from messages, runs, and updates on SQLite", () => {
    const sqlite = new Database(":memory:");
    migrate(sqlite);
    sqlite.prepare(`DELETE FROM schema_migrations WHERE id = '012_last_activity'`).run();
    sqlite.exec(`DROP INDEX IF EXISTS cards_project_activity`);
    sqlite.exec(`DROP INDEX IF EXISTS cards_project_status_activity`);
    sqlite.exec(`DROP INDEX IF EXISTS rooms_project_kind_activity`);
    sqlite.exec(`DROP INDEX IF EXISTS agent_runs_card`);
    sqlite.exec(`ALTER TABLE cards DROP COLUMN last_activity_at`);
    sqlite.exec(`ALTER TABLE rooms DROP COLUMN last_activity_at`);

    const created = 1_700_000_000_000;
    const updated = created + 1_000;
    const messageAt = created + 5_000;
    const runAt = created + 9_000;
    sqlite
      .prepare(
        `INSERT INTO projects (id, organization_id, name, slug, description, issue_tracker, created_at, updated_at)
         VALUES ('prj_act', 'org_act', 'Activity', 'activity', '', 'native', ?, ?)`,
      )
      .run(created, created);
    sqlite
      .prepare(
        `INSERT INTO cards (id, project_id, room_id, title, body, status, branch_name, worktree_path, created_at, updated_at)
         VALUES ('crd_act', 'prj_act', 'rom_act', 'Work', '', 'backlog', 'viocode/card-crd_act', '/tmp/wt', ?, ?)`,
      )
      .run(created, updated);
    sqlite
      .prepare(
        `INSERT INTO rooms (id, project_id, kind, title, card_id, participant_ids, created_at, updated_at)
         VALUES ('rom_act', 'prj_act', 'card', 'Work', 'crd_act', '[]', ?, ?)`,
      )
      .run(created, updated);
    sqlite
      .prepare(
        `INSERT INTO messages (id, room_id, author_type, author_id, author_name, body, mentions, created_at)
         VALUES ('msg_act', 'rom_act', 'human', 'local', 'Local', 'hello', '[]', ?)`,
      )
      .run(messageAt);
    sqlite
      .prepare(
        `INSERT INTO agent_runs (id, room_id, card_id, adapter_id, status, prompt, output, step_count, token_count, started_at, finished_at, created_at)
         VALUES ('run_act', 'rom_act', 'crd_act', 'mock', 'succeeded', 'go', '', 0, 0, ?, ?, ?)`,
      )
      .run(runAt, runAt, runAt);

    migrate(sqlite);
    const card = sqlite.prepare(`SELECT last_activity_at FROM cards WHERE id = 'crd_act'`).get() as { last_activity_at: number };
    const room = sqlite.prepare(`SELECT last_activity_at FROM rooms WHERE id = 'rom_act'`).get() as { last_activity_at: number };
    expect(card.last_activity_at).toBe(runAt);
    expect(room.last_activity_at).toBe(runAt);
    expect(SCHEMA_MIGRATION_IDS).toContain("012_last_activity");
    sqlite.close();
  });

  it("backfills last activity on Postgres", async () => {
    if (!(await postgresAvailable())) {
      console.warn("Skipping Postgres last activity migration test: no Postgres at", POSTGRES_URL);
      return;
    }
    const name = `viocode_activity_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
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
      await sql`DELETE FROM schema_migrations WHERE id = '012_last_activity'`;
      await sql`DROP INDEX IF EXISTS cards_project_activity`;
      await sql`DROP INDEX IF EXISTS cards_project_status_activity`;
      await sql`DROP INDEX IF EXISTS rooms_project_kind_activity`;
      await sql`DROP INDEX IF EXISTS agent_runs_card`;
      await sql`ALTER TABLE cards DROP COLUMN IF EXISTS last_activity_at`;
      await sql`ALTER TABLE rooms DROP COLUMN IF EXISTS last_activity_at`;
      await sql`
        INSERT INTO projects (id, organization_id, name, slug, description, issue_tracker, created_at, updated_at)
        VALUES ('prj_act', 'org_act', 'Activity', 'activity', '', 'native', NOW(), NOW())
      `;
      await sql`
        INSERT INTO cards (id, project_id, room_id, title, body, status, branch_name, worktree_path, created_at, updated_at)
        VALUES ('crd_act', 'prj_act', 'rom_act', 'Work', '', 'backlog', 'viocode/card-crd_act', '/tmp/wt', NOW() - INTERVAL '2 minutes', NOW() - INTERVAL '1 minute')
      `;
      await sql`
        INSERT INTO rooms (id, project_id, kind, title, card_id, participant_ids, created_at, updated_at)
        VALUES ('rom_act', 'prj_act', 'card', 'Work', 'crd_act', '[]'::jsonb, NOW() - INTERVAL '2 minutes', NOW() - INTERVAL '1 minute')
      `;
      await sql`
        INSERT INTO messages (id, room_id, author_type, author_id, author_name, body, mentions, created_at)
        VALUES ('msg_act', 'rom_act', 'human', 'local', 'Local', 'hello', '[]'::jsonb, NOW())
      `;
      await migratePostgres(sql);
      const [card] = await sql<{ last_activity_at: Date; updated_at: Date }[]>`
        SELECT last_activity_at, updated_at FROM cards WHERE id = 'crd_act'
      `;
      const [message] = await sql<{ created_at: Date }[]>`SELECT created_at FROM messages WHERE id = 'msg_act'`;
      expect(card?.last_activity_at.getTime()).toBe(message?.created_at.getTime());
    } finally {
      await sql.end({ timeout: 5 });
    }
  });
});
