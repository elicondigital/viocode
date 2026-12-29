import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { migrate } from "../src/migrate.js";
import { SCHEMA_MIGRATION_IDS } from "../src/schema-migrations.js";

describe("organization admin migration", () => {
  it("promotes a creator when an organization has no admin", () => {
    const sqlite = new Database(":memory:");
    migrate(sqlite);
    sqlite.prepare(`DELETE FROM schema_migrations WHERE id = '009_org_admins'`).run();
    const now = Date.now();
    sqlite
      .prepare(
        `INSERT INTO users (id, email, handle, display_name, password_hash, password_salt, role, created_at, updated_at)
         VALUES ('usr_ada', 'ada@acme.dev', 'ada', 'Ada', 'hash', 'salt', 'member', ?, ?)`,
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
         VALUES ('omb_ada', 'org_acme', 'usr_ada', 'member', ?)`,
      )
      .run(now);
    migrate(sqlite);
    const row = sqlite.prepare(`SELECT role FROM organization_members WHERE id = 'omb_ada'`).get() as { role: string };
    expect(row.role).toBe("owner");
    expect(SCHEMA_MIGRATION_IDS).toContain("009_org_admins");
    sqlite.close();
  });
});
