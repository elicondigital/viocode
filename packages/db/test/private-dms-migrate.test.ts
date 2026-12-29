import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { migrate } from "../src/migrate.js";
import { SCHEMA_MIGRATION_IDS } from "../src/schema-migrations.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

describe("private DM migration", () => {
  it("converts reliable legacy DMs and keeps uncertain history as channels", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "viocode-dm-migrate-"));
    tempDirs.push(dir);
    const sqlite = new Database(path.join(dir, "legacy.sqlite"));
    migrate(sqlite);
    sqlite.prepare(`DELETE FROM schema_migrations WHERE id = '008_private_dms'`).run();

    const now = Date.now();
    sqlite
      .prepare(
        `INSERT INTO users (id, email, handle, display_name, password_hash, password_salt, role, created_at, updated_at)
         VALUES ('usr_ada', 'ada@acme.dev', 'ada', 'Ada', 'hash', 'salt', 'owner', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO organizations (id, name, slug, kind, invite_code, created_by_user_id, created_at, updated_at)
         VALUES ('org_acme', 'Acme', 'acme', 'organization', 'invite', 'usr_ada', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO organization_members (id, organization_id, user_id, role, created_at)
         VALUES ('omb_ada', 'org_acme', 'usr_ada', 'owner', ?)`,
      )
      .run(now);
    sqlite
      .prepare(
        `INSERT INTO projects (id, organization_id, name, slug, description, issue_tracker, created_at, updated_at)
         VALUES ('prj_acme', 'org_acme', 'Board', 'board', '', 'native', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO agents (id, organization_id, name, handle, provider, instructions, created_at, updated_at)
         VALUES ('agt_mock', 'org_acme', 'Mock', 'mock', 'mock', '', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO rooms (id, organization_id, project_id, kind, title, participant_ids, created_at, updated_at)
         VALUES ('rom_reliable', 'org_acme', 'prj_acme', 'dm', 'Mock', '[]', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO messages (id, room_id, author_type, author_id, author_name, body, mentions, created_at)
         VALUES ('msg_reliable', 'rom_reliable', 'human', 'usr_ada', 'Ada', 'keep this DM', '[]', ?)`,
      )
      .run(now);
    sqlite
      .prepare(
        `INSERT INTO rooms (id, organization_id, project_id, kind, title, participant_ids, created_at, updated_at)
         VALUES ('rom_guess', 'org_acme', 'prj_acme', 'dm', 'Random room', '[]', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO messages (id, room_id, author_type, author_id, author_name, body, mentions, created_at)
         VALUES ('msg_guess', 'rom_guess', 'human', 'usr_ada', 'Ada', 'keep this channel', '[]', ?)`,
      )
      .run(now);

    migrate(sqlite);

    const reliable = sqlite.prepare(`SELECT kind, project_id, dm_peer_kind, dm_peer_id, dm_user_id FROM rooms WHERE id = 'rom_reliable'`).get() as {
      kind: string;
      project_id: string | null;
      dm_peer_kind: string | null;
      dm_peer_id: string | null;
      dm_user_id: string | null;
    };
    expect(reliable).toMatchObject({
      kind: "dm",
      project_id: null,
      dm_peer_kind: "agent",
      dm_peer_id: "agt_mock",
      dm_user_id: "usr_ada",
    });
    const kept = sqlite.prepare(`SELECT body FROM messages WHERE id = 'msg_reliable'`).get() as { body: string };
    expect(kept.body).toBe("keep this DM");

    const guessed = sqlite.prepare(`SELECT kind, project_id FROM rooms WHERE id = 'rom_guess'`).get() as {
      kind: string;
      project_id: string | null;
    };
    expect(guessed).toEqual({ kind: "channel", project_id: "prj_acme" });
    const channelMessage = sqlite.prepare(`SELECT body FROM messages WHERE id = 'msg_guess'`).get() as { body: string };
    expect(channelMessage.body).toBe("keep this channel");

    const applied = sqlite.prepare(`SELECT id FROM schema_migrations`).all() as Array<{ id: string }>;
    expect(applied.map((row) => row.id)).toContain("008_private_dms");
    expect(SCHEMA_MIGRATION_IDS).toContain("008_private_dms");
    sqlite.close();
  });
});
