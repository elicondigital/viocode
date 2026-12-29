import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { decideLegacyDm } from "./private-dms.js";
import { SCHEMA_MIGRATION_IDS, type SchemaMigrationId } from "./schema-migrations.js";

const CREATE_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  invite_code TEXT NOT NULL,
  created_by_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS organization_members (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  organization_id TEXT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  repo_root TEXT,
  git_provider TEXT,
  git_remote TEXT,
  issue_tracker TEXT NOT NULL DEFAULT 'native',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS board_columns (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  position INTEGER NOT NULL,
  color TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  room_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  spec TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'backlog',
  external_key TEXT,
  branch_name TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  pull_request_url TEXT,
  pull_request_number INTEGER,
  pull_request_status TEXT,
  external_tracker TEXT,
  external_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  card_id TEXT REFERENCES cards(id),
  participant_ids TEXT NOT NULL DEFAULT '[]',
  working_dir TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  author_type TEXT NOT NULL,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  mentions TEXT NOT NULL DEFAULT '[]',
  agent_run_id TEXT,
  parent_message_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  card_id TEXT,
  adapter_id TEXT NOT NULL,
  status TEXT NOT NULL,
  prompt TEXT NOT NULL,
  output TEXT NOT NULL DEFAULT '',
  step_count INTEGER NOT NULL DEFAULT 0,
  token_count INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER,
  finished_at INTEGER,
  created_at INTEGER NOT NULL,
  handle TEXT,
  display_name TEXT,
  parent_message_id TEXT
);

CREATE TABLE IF NOT EXISTS guardrail_events (
  id TEXT PRIMARY KEY,
  agent_run_id TEXT NOT NULL REFERENCES agent_runs(id),
  card_id TEXT,
  kind TEXT NOT NULL,
  decision TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_configs (
  id TEXT PRIMARY KEY,
  organization_id TEXT,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  encrypted_secret TEXT,
  base_url TEXT,
  model TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  organization_id TEXT,
  name TEXT NOT NULL,
  handle TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT,
  instructions TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_env_vars (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  key TEXT NOT NULL,
  encrypted_value TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_memories (
  id TEXT PRIMARY KEY,
  organization_id TEXT,
  agent_id TEXT REFERENCES agents(id),
  project_id TEXT REFERENCES projects(id),
  scope TEXT NOT NULL DEFAULT 'agent',
  tier TEXT NOT NULL DEFAULT 'memory',
  text TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  metadata TEXT NOT NULL DEFAULT '{}',
  source_room_id TEXT,
  source_card_id TEXT,
  contributor_type TEXT,
  contributor_id TEXT,
  contributor_name TEXT,
  embedding TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS project_agent_roles (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  role TEXT NOT NULL,
  responsibilities TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS review_comments (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cards(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  file_path TEXT NOT NULL,
  line INTEGER NOT NULL,
  side TEXT NOT NULL DEFAULT 'new',
  body TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_id TEXT,
  message_id TEXT,
  external_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  organization_id TEXT NOT NULL DEFAULT '',
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id, key)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  active_organization_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'cookie',
  organization_id TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS project_members (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'member',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS project_git_integrations (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  provider TEXT NOT NULL,
  base_url TEXT,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  default_base_branch TEXT NOT NULL DEFAULT 'main',
  username TEXT,
  encrypted_token TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS project_jira_configs (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  enabled INTEGER NOT NULL DEFAULT 0,
  base_url TEXT NOT NULL DEFAULT '',
  auth_mode TEXT NOT NULL DEFAULT 'basic',
  email TEXT,
  encrypted_token TEXT,
  project_key TEXT NOT NULL DEFAULT '',
  jql_filter TEXT,
  sync_direction TEXT NOT NULL DEFAULT 'bidirectional',
  status_mapping TEXT NOT NULL DEFAULT '{}',
  sync_interval_seconds INTEGER NOT NULL DEFAULT 0,
  last_synced_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  card_id TEXT NOT NULL REFERENCES cards(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  agent_run_id TEXT,
  action TEXT NOT NULL DEFAULT 'push_and_pr',
  status TEXT NOT NULL DEFAULT 'pending',
  requested_by TEXT,
  decided_by TEXT,
  decided_at INTEGER,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS message_reactions (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id),
  user_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS saved_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  message_id TEXT NOT NULL REFERENCES messages(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS message_attachments (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  message_id TEXT,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_path TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_project_paths (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  local_path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_room_paths (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  local_path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

const INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS organization_members_org ON organization_members(organization_id);
CREATE INDEX IF NOT EXISTS organization_members_user ON organization_members(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS organization_members_org_user ON organization_members(organization_id, user_id);
CREATE INDEX IF NOT EXISTS board_columns_project ON board_columns(project_id);
CREATE UNIQUE INDEX IF NOT EXISTS board_columns_project_key ON board_columns(project_id, key);
CREATE INDEX IF NOT EXISTS cards_project_status ON cards(project_id, status);
CREATE INDEX IF NOT EXISTS cards_project_external ON cards(project_id, external_key);
CREATE INDEX IF NOT EXISTS rooms_project_kind ON rooms(project_id, kind);
CREATE INDEX IF NOT EXISTS messages_room_created ON messages(room_id, created_at);
CREATE INDEX IF NOT EXISTS messages_parent ON messages(parent_message_id);
CREATE INDEX IF NOT EXISTS agent_runs_room ON agent_runs(room_id);
CREATE INDEX IF NOT EXISTS guardrail_events_run ON guardrail_events(agent_run_id);
CREATE INDEX IF NOT EXISTS agent_env_vars_agent ON agent_env_vars(agent_id);
CREATE INDEX IF NOT EXISTS agent_memories_agent ON agent_memories(agent_id);
CREATE INDEX IF NOT EXISTS agent_memories_project ON agent_memories(project_id);
CREATE INDEX IF NOT EXISTS agent_memories_org ON agent_memories(organization_id);
CREATE INDEX IF NOT EXISTS agent_memories_tier ON agent_memories(tier);
CREATE INDEX IF NOT EXISTS project_agent_roles_project ON project_agent_roles(project_id);
CREATE INDEX IF NOT EXISTS project_agent_roles_agent ON project_agent_roles(agent_id);
CREATE UNIQUE INDEX IF NOT EXISTS project_agent_roles_project_agent ON project_agent_roles(project_id, agent_id);
CREATE INDEX IF NOT EXISTS review_comments_card ON review_comments(card_id);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS project_members_project ON project_members(project_id);
CREATE INDEX IF NOT EXISTS project_members_user ON project_members(user_id);
CREATE INDEX IF NOT EXISTS approval_requests_card ON approval_requests(card_id);
CREATE INDEX IF NOT EXISTS approval_requests_status ON approval_requests(status);
CREATE INDEX IF NOT EXISTS message_reactions_message ON message_reactions(message_id);
CREATE UNIQUE INDEX IF NOT EXISTS message_reactions_unique ON message_reactions(message_id, user_id, emoji);
CREATE INDEX IF NOT EXISTS saved_messages_user_org ON saved_messages(user_id, organization_id);
CREATE UNIQUE INDEX IF NOT EXISTS saved_messages_user_message ON saved_messages(user_id, message_id);
CREATE INDEX IF NOT EXISTS message_attachments_room ON message_attachments(room_id);
CREATE INDEX IF NOT EXISTS message_attachments_message ON message_attachments(message_id);
CREATE INDEX IF NOT EXISTS user_project_paths_user ON user_project_paths(user_id);
CREATE INDEX IF NOT EXISTS user_project_paths_project ON user_project_paths(project_id);
CREATE UNIQUE INDEX IF NOT EXISTS user_project_paths_user_project ON user_project_paths(user_id, project_id);
CREATE INDEX IF NOT EXISTS user_room_paths_user ON user_room_paths(user_id);
CREATE INDEX IF NOT EXISTS user_room_paths_room ON user_room_paths(room_id);
CREATE UNIQUE INDEX IF NOT EXISTS user_room_paths_user_room ON user_room_paths(user_id, room_id);
CREATE UNIQUE INDEX IF NOT EXISTS projects_org_slug ON projects(organization_id, slug);
CREATE UNIQUE INDEX IF NOT EXISTS agents_org_handle ON agents(organization_id, handle);
CREATE UNIQUE INDEX IF NOT EXISTS provider_configs_org_kind ON provider_configs(organization_id, kind);
`;

const DEFAULT_COLUMNS = [
  { key: "backlog", label: "Backlog", color: "muted" },
  { key: "in_progress", label: "In Progress", color: "info" },
  { key: "review", label: "Review", color: "hold" },
  { key: "done", label: "Done", color: "ok" },
] as const;

function tableSql(sqlite: Database.Database, table: string): string {
  const row = sqlite.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table) as
    | { sql: string }
    | undefined;
  return row?.sql ?? "";
}

function columnNames(sqlite: Database.Database, table: string): string[] {
  return (sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((item) => item.name);
}

function ensureColumn(sqlite: Database.Database, table: string, column: string, ddl: string): void {
  if (!columnNames(sqlite, table).includes(column)) sqlite.exec(ddl);
}

function rebuildTable(sqlite: Database.Database, table: string, createSql: string, columns: string[]): void {
  const existing = columnNames(sqlite, table);
  const copy = columns.filter((column) => existing.includes(column));
  const next = `${table}_new`;
  sqlite.exec(`DROP TABLE IF EXISTS ${next}`);
  sqlite.exec(createSql.replace(`CREATE TABLE ${table}`, `CREATE TABLE ${next}`));
  if (copy.length > 0) {
    sqlite.exec(`INSERT INTO ${next} (${copy.join(", ")}) SELECT ${copy.join(", ")} FROM ${table}`);
  }
  sqlite.exec(`DROP TABLE ${table}`);
  sqlite.exec(`ALTER TABLE ${next} RENAME TO ${table}`);
}

function createId(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString("hex")}`;
}

function addColumns(sqlite: Database.Database): void {
  ensureColumn(sqlite, "cards", "pull_request_status", "ALTER TABLE cards ADD COLUMN pull_request_status TEXT");
  ensureColumn(sqlite, "cards", "external_tracker", "ALTER TABLE cards ADD COLUMN external_tracker TEXT");
  ensureColumn(sqlite, "cards", "external_url", "ALTER TABLE cards ADD COLUMN external_url TEXT");
  ensureColumn(sqlite, "cards", "spec", "ALTER TABLE cards ADD COLUMN spec TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "cards", "plan", "ALTER TABLE cards ADD COLUMN plan TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "review_comments", "author_id", "ALTER TABLE review_comments ADD COLUMN author_id TEXT");
  ensureColumn(sqlite, "review_comments", "external_id", "ALTER TABLE review_comments ADD COLUMN external_id TEXT");
  ensureColumn(sqlite, "rooms", "working_dir", "ALTER TABLE rooms ADD COLUMN working_dir TEXT");
  ensureColumn(sqlite, "projects", "organization_id", "ALTER TABLE projects ADD COLUMN organization_id TEXT");
  ensureColumn(sqlite, "agents", "organization_id", "ALTER TABLE agents ADD COLUMN organization_id TEXT");
  ensureColumn(sqlite, "agents", "avatar_url", "ALTER TABLE agents ADD COLUMN avatar_url TEXT");
  ensureColumn(sqlite, "provider_configs", "organization_id", "ALTER TABLE provider_configs ADD COLUMN organization_id TEXT");
  ensureColumn(sqlite, "agent_memories", "organization_id", "ALTER TABLE agent_memories ADD COLUMN organization_id TEXT");
  ensureColumn(sqlite, "agent_memories", "tier", "ALTER TABLE agent_memories ADD COLUMN tier TEXT NOT NULL DEFAULT 'memory'");
  ensureColumn(sqlite, "agent_memories", "contributor_type", "ALTER TABLE agent_memories ADD COLUMN contributor_type TEXT");
  ensureColumn(sqlite, "agent_memories", "contributor_id", "ALTER TABLE agent_memories ADD COLUMN contributor_id TEXT");
  ensureColumn(sqlite, "agent_memories", "contributor_name", "ALTER TABLE agent_memories ADD COLUMN contributor_name TEXT");
  ensureColumn(sqlite, "users", "active_organization_id", "ALTER TABLE users ADD COLUMN active_organization_id TEXT");
  ensureColumn(sqlite, "messages", "parent_message_id", "ALTER TABLE messages ADD COLUMN parent_message_id TEXT");
  ensureColumn(sqlite, "app_settings", "organization_id", "ALTER TABLE app_settings ADD COLUMN organization_id TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "sessions", "organization_id", "ALTER TABLE sessions ADD COLUMN organization_id TEXT");
}

function bindSessionOrganizations(sqlite: Database.Database): void {
  if (!columnNames(sqlite, "sessions").includes("organization_id")) return;
  sqlite.exec(`
    UPDATE sessions
    SET organization_id = (
      SELECT users.active_organization_id FROM users WHERE users.id = sessions.user_id
    )
    WHERE organization_id IS NULL
      AND EXISTS (
        SELECT 1 FROM users
        WHERE users.id = sessions.user_id
          AND users.active_organization_id IS NOT NULL
      )
  `);
}

function seedBoardColumns(sqlite: Database.Database): void {
  const projects = sqlite.prepare(`SELECT id FROM projects`).all() as Array<{ id: string }>;
  const existing = sqlite.prepare(`SELECT project_id, key FROM board_columns`).all() as Array<{ project_id: string; key: string }>;
  const have = new Map<string, Set<string>>();
  for (const row of existing) {
    const keys = have.get(row.project_id) ?? new Set<string>();
    keys.add(row.key);
    have.set(row.project_id, keys);
  }
  const insert = sqlite.prepare(
    `INSERT INTO board_columns (id, project_id, key, label, position, color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const now = Date.now();
  for (const project of projects) {
    const keys = have.get(project.id);
    if (!keys) {
      DEFAULT_COLUMNS.forEach((column, index) => {
        insert.run(`bcl_${project.id}_${column.key}`, project.id, column.key, column.label, index, column.color, now);
      });
      continue;
    }
    if (!keys.has("backlog")) continue;
    DEFAULT_COLUMNS.forEach((column, index) => {
      if (!keys.has(column.key)) {
        insert.run(`bcl_${project.id}_${column.key}`, project.id, column.key, column.label, index, column.color, now);
      }
    });
  }
}

function pickOwner(sqlite: Database.Database): { id: string; handle: string; display_name: string } | undefined {
  const human = sqlite
    .prepare(
      `SELECT id, handle, display_name FROM users WHERE id <> 'local' ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at ASC LIMIT 1`,
    )
    .get() as { id: string; handle: string; display_name: string } | undefined;
  if (human) return human;
  return sqlite
    .prepare(`SELECT id, handle, display_name FROM users ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at ASC LIMIT 1`)
    .get() as { id: string; handle: string; display_name: string } | undefined;
}

function backfill(sqlite: Database.Database): void {
  sqlite.exec(`UPDATE cards SET spec = '' WHERE spec IS NULL`);
  sqlite.exec(`UPDATE cards SET plan = '' WHERE plan IS NULL`);
  sqlite.exec(`UPDATE agent_memories SET tier = 'memory' WHERE tier IS NULL OR tier = ''`);

  const owner = pickOwner(sqlite);
  if (owner) {
    const existing = sqlite
      .prepare(
        `SELECT o.id AS id
         FROM organizations o
         JOIN organization_members m ON m.organization_id = o.id
         WHERE m.user_id = ? AND o.kind = 'personal' AND o.created_by_user_id = ?
         ORDER BY o.created_at ASC
         LIMIT 1`,
      )
      .get(owner.id, owner.id) as { id: string } | undefined;

    let organizationId = existing?.id;
    const now = Date.now();
    if (!organizationId) {
      organizationId = createId("org");
      let slug = owner.id === "local" ? "personal-local" : `personal-${owner.handle || "owner"}`;
      const slugTaken = sqlite.prepare(`SELECT 1 FROM organizations WHERE slug = ?`).get(slug);
      if (slugTaken) slug = `${slug}-${organizationId.slice(-6)}`;
      sqlite
        .prepare(
          `INSERT INTO organizations (id, name, slug, kind, invite_code, created_by_user_id, created_at, updated_at)
           VALUES (?, ?, ?, 'personal', ?, ?, ?, ?)`,
        )
        .run(
          organizationId,
          owner.id === "local" ? "Personal" : `${owner.display_name}'s workspace`,
          slug,
          `migrated-${organizationId.slice(-8)}`,
          owner.id,
          now,
          now,
        );
      sqlite
        .prepare(
          `INSERT INTO organization_members (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)`,
        )
        .run(createId("omb"), organizationId, owner.id, now);
    }

    sqlite.prepare(`UPDATE projects SET organization_id = ? WHERE organization_id IS NULL`).run(organizationId);
    sqlite.prepare(`UPDATE agents SET organization_id = ? WHERE organization_id IS NULL`).run(organizationId);
    sqlite.prepare(`UPDATE provider_configs SET organization_id = ? WHERE organization_id IS NULL`).run(organizationId);
    sqlite.prepare(`UPDATE agent_memories SET organization_id = ? WHERE organization_id IS NULL`).run(organizationId);

    if (columnNames(sqlite, "app_settings").includes("organization_id")) {
      sqlite
        .prepare(`UPDATE app_settings SET organization_id = ? WHERE organization_id IS NULL OR organization_id = ''`)
        .run(organizationId);
    }

    sqlite
      .prepare(
        `UPDATE users SET active_organization_id = ? WHERE id = ? AND (active_organization_id IS NULL OR active_organization_id = '')`,
      )
      .run(organizationId, owner.id);

    const projects = sqlite.prepare(`SELECT id FROM projects`).all() as Array<{ id: string }>;
    const member = sqlite.prepare(`SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?`);
    const insertMember = sqlite.prepare(
      `INSERT INTO project_members (id, project_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)`,
    );
    for (const project of projects) {
      if (!member.get(project.id, owner.id)) insertMember.run(createId("pmb"), project.id, owner.id, now);
    }
  }

  seedBoardColumns(sqlite);
}

function applyConstraints(sqlite: Database.Database): void {
  const projectsSql = tableSql(sqlite, "projects");
  if (projectsSql.includes("slug TEXT NOT NULL UNIQUE") || projectsSql.includes("slug TEXT UNIQUE")) {
    rebuildTable(
      sqlite,
      "projects",
      `CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        organization_id TEXT,
        name TEXT NOT NULL,
        slug TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        repo_root TEXT,
        git_provider TEXT,
        git_remote TEXT,
        issue_tracker TEXT NOT NULL DEFAULT 'native',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      [
        "id",
        "organization_id",
        "name",
        "slug",
        "description",
        "repo_root",
        "git_provider",
        "git_remote",
        "issue_tracker",
        "created_at",
        "updated_at",
      ],
    );
  }

  const agentsSql = tableSql(sqlite, "agents");
  if (agentsSql.includes("handle TEXT NOT NULL UNIQUE") || agentsSql.includes("handle TEXT UNIQUE")) {
    rebuildTable(
      sqlite,
      "agents",
      `CREATE TABLE agents (
        id TEXT PRIMARY KEY,
        organization_id TEXT,
        name TEXT NOT NULL,
        handle TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT,
        instructions TEXT NOT NULL DEFAULT '',
        avatar_url TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      ["id", "organization_id", "name", "handle", "provider", "model", "instructions", "avatar_url", "created_at", "updated_at"],
    );
  }

  const providersSql = tableSql(sqlite, "provider_configs");
  if (providersSql.includes("kind TEXT NOT NULL UNIQUE") || providersSql.includes("kind TEXT UNIQUE")) {
    rebuildTable(
      sqlite,
      "provider_configs",
      `CREATE TABLE provider_configs (
        id TEXT PRIMARY KEY,
        organization_id TEXT,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        encrypted_secret TEXT,
        base_url TEXT,
        model TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      [
        "id",
        "organization_id",
        "kind",
        "label",
        "enabled",
        "encrypted_secret",
        "base_url",
        "model",
        "created_at",
        "updated_at",
      ],
    );
  }

  const settingsSql = tableSql(sqlite, "app_settings");
  if (!columnNames(sqlite, "app_settings").includes("organization_id") || settingsSql.includes("key TEXT PRIMARY KEY")) {
    rebuildTable(
      sqlite,
      "app_settings",
      `CREATE TABLE app_settings (
        organization_id TEXT NOT NULL DEFAULT '',
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (organization_id, key)
      )`,
      ["organization_id", "key", "value", "updated_at"],
    );
  }

  sqlite.exec(INDEXES_SQL);
}

function repairMemberships(sqlite: Database.Database): void {
  const users = sqlite
    .prepare(`SELECT id, handle, display_name, active_organization_id FROM users`)
    .all() as Array<{ id: string; handle: string; display_name: string; active_organization_id: string | null }>;
  const findPersonal = sqlite.prepare(
    `SELECT o.id AS id
     FROM organizations o
     JOIN organization_members m ON m.organization_id = o.id
     WHERE m.user_id = ? AND o.kind = 'personal' AND o.created_by_user_id = ?
     ORDER BY o.created_at ASC
     LIMIT 1`,
  );
  const slugTaken = sqlite.prepare(`SELECT 1 FROM organizations WHERE slug = ?`);
  const insertOrg = sqlite.prepare(
    `INSERT INTO organizations (id, name, slug, kind, invite_code, created_by_user_id, created_at, updated_at)
     VALUES (?, ?, ?, 'personal', ?, ?, ?, ?)`,
  );
  const insertMember = sqlite.prepare(
    `INSERT INTO organization_members (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)`,
  );
  const memberOf = sqlite.prepare(`SELECT 1 FROM organization_members WHERE organization_id = ? AND user_id = ?`);
  const setActive = sqlite.prepare(`UPDATE users SET active_organization_id = ?, updated_at = ? WHERE id = ?`);
  const now = Date.now();

  for (const user of users) {
    const existing = findPersonal.get(user.id, user.id) as { id: string } | undefined;
    let organizationId = existing?.id;
    if (!organizationId) {
      organizationId = createId("org");
      let slug = user.id === "local" ? "personal-local" : `personal-${user.handle || "user"}`;
      if (slugTaken.get(slug)) slug = `${slug}-${organizationId.slice(-6)}`;
      insertOrg.run(
        organizationId,
        user.id === "local" ? "Personal" : `${user.display_name}'s workspace`,
        slug,
        `repair-${organizationId.slice(-8)}`,
        user.id,
        now,
        now,
      );
      insertMember.run(createId("omb"), organizationId, user.id, now);
    } else if (!memberOf.get(organizationId, user.id)) {
      insertMember.run(createId("omb"), organizationId, user.id, now);
    }

    const active = user.active_organization_id?.trim() || "";
    if (!active || !memberOf.get(active, user.id)) {
      setActive.run(organizationId, now, user.id);
    }
  }

  bindSessionOrganizations(sqlite);
}

function migrateUserLocalPaths(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS user_project_paths (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL REFERENCES projects(id),
      local_path TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS user_room_paths (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      room_id TEXT NOT NULL REFERENCES rooms(id),
      local_path TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS user_project_paths_user ON user_project_paths(user_id);
    CREATE INDEX IF NOT EXISTS user_project_paths_project ON user_project_paths(project_id);
    CREATE UNIQUE INDEX IF NOT EXISTS user_project_paths_user_project ON user_project_paths(user_id, project_id);
    CREATE INDEX IF NOT EXISTS user_room_paths_user ON user_room_paths(user_id);
    CREATE INDEX IF NOT EXISTS user_room_paths_room ON user_room_paths(room_id);
    CREATE UNIQUE INDEX IF NOT EXISTS user_room_paths_user_room ON user_room_paths(user_id, room_id);
  `);

  const now = Date.now();
  const projects = sqlite
    .prepare(`SELECT id, repo_root FROM projects WHERE repo_root IS NOT NULL AND TRIM(repo_root) <> ''`)
    .all() as Array<{ id: string; repo_root: string }>;
  const ownerForProject = sqlite.prepare(
    `SELECT user_id FROM project_members WHERE project_id = ? ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at ASC LIMIT 1`,
  );
  const existingProjectPath = sqlite.prepare(`SELECT 1 FROM user_project_paths WHERE user_id = ? AND project_id = ?`);
  const insertProjectPath = sqlite.prepare(
    `INSERT INTO user_project_paths (id, user_id, project_id, local_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const project of projects) {
    const owner = ownerForProject.get(project.id) as { user_id: string } | undefined;
    if (!owner) continue;
    if (existingProjectPath.get(owner.user_id, project.id)) continue;
    insertProjectPath.run(createId("upp"), owner.user_id, project.id, project.repo_root.trim(), now, now);
  }

  const rooms = sqlite
    .prepare(`SELECT id, project_id, working_dir FROM rooms WHERE working_dir IS NOT NULL AND TRIM(working_dir) <> ''`)
    .all() as Array<{ id: string; project_id: string; working_dir: string }>;
  const existingRoomPath = sqlite.prepare(`SELECT 1 FROM user_room_paths WHERE user_id = ? AND room_id = ?`);
  const insertRoomPath = sqlite.prepare(
    `INSERT INTO user_room_paths (id, user_id, room_id, local_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const room of rooms) {
    const owner = ownerForProject.get(room.project_id) as { user_id: string } | undefined;
    if (!owner) continue;
    if (existingRoomPath.get(owner.user_id, room.id)) continue;
    insertRoomPath.run(createId("urp"), owner.user_id, room.id, room.working_dir.trim(), now, now);
  }
}

function migratePrivateDms(sqlite: Database.Database): void {
  const roomsSql = tableSql(sqlite, "rooms");
  if (!columnNames(sqlite, "rooms").includes("dm_pair_key") || roomsSql.includes("project_id TEXT NOT NULL")) {
    rebuildTable(
      sqlite,
      "rooms",
      `CREATE TABLE rooms (
        id TEXT PRIMARY KEY,
        organization_id TEXT,
        project_id TEXT REFERENCES projects(id),
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        card_id TEXT REFERENCES cards(id),
        participant_ids TEXT NOT NULL DEFAULT '[]',
        working_dir TEXT,
        dm_user_id TEXT,
        dm_peer_kind TEXT,
        dm_peer_id TEXT,
        dm_pair_key TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      [
        "id",
        "organization_id",
        "project_id",
        "kind",
        "title",
        "card_id",
        "participant_ids",
        "working_dir",
        "dm_user_id",
        "dm_peer_kind",
        "dm_peer_id",
        "dm_pair_key",
        "created_at",
        "updated_at",
      ],
    );
  }

  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS rooms_project_kind ON rooms(project_id, kind);
    CREATE INDEX IF NOT EXISTS rooms_organization_kind ON rooms(organization_id, kind);
    CREATE UNIQUE INDEX IF NOT EXISTS rooms_dm_pair_key ON rooms(dm_pair_key);
  `);

  sqlite.exec(`
    UPDATE rooms
    SET organization_id = (
      SELECT projects.organization_id FROM projects WHERE projects.id = rooms.project_id
    )
    WHERE organization_id IS NULL AND project_id IS NOT NULL
  `);

  convertLegacySqliteDms(sqlite);
}

function convertLegacySqliteDms(sqlite: Database.Database): void {
  const rooms = sqlite
    .prepare(
      `SELECT id, organization_id, project_id, title FROM rooms WHERE kind = 'dm' AND (dm_pair_key IS NULL OR dm_pair_key = '')`,
    )
    .all() as Array<{ id: string; organization_id: string | null; project_id: string | null; title: string }>;
  const agentsForOrg = sqlite.prepare(`SELECT id, handle, name FROM agents WHERE organization_id = ?`);
  const membersForOrg = sqlite.prepare(
    `SELECT m.user_id AS userId, u.handle AS handle, u.display_name AS displayName
     FROM organization_members m
     JOIN users u ON u.id = m.user_id
     WHERE m.organization_id = ?`,
  );
  const humanAuthors = sqlite.prepare(
    `SELECT DISTINCT author_id AS authorId FROM messages WHERE room_id = ? AND author_type = 'human'`,
  );
  const existingPair = sqlite.prepare(`SELECT id FROM rooms WHERE dm_pair_key = ?`);
  const asChannel = sqlite.prepare(`UPDATE rooms SET kind = 'channel', dm_user_id = NULL, dm_peer_kind = NULL, dm_peer_id = NULL, dm_pair_key = NULL WHERE id = ?`);
  const asAgentDm = sqlite.prepare(
    `UPDATE rooms
     SET organization_id = ?, project_id = NULL, kind = 'dm', title = ?, participant_ids = ?, dm_user_id = ?, dm_peer_kind = 'agent', dm_peer_id = ?, dm_pair_key = ?
     WHERE id = ?`,
  );
  const asUserDm = sqlite.prepare(
    `UPDATE rooms
     SET organization_id = ?, project_id = NULL, kind = 'dm', title = ?, participant_ids = ?, dm_user_id = ?, dm_peer_kind = 'user', dm_peer_id = ?, dm_pair_key = ?
     WHERE id = ?`,
  );

  for (const room of rooms) {
    const organizationId = room.organization_id;
    if (!organizationId) {
      asChannel.run(room.id);
      continue;
    }
    const agents = agentsForOrg.all(organizationId) as Array<{ id: string; handle: string; name: string }>;
    const members = membersForOrg.all(organizationId) as Array<{ userId: string; handle: string; displayName: string }>;
    const humanAuthorIds = (humanAuthors.all(room.id) as Array<{ authorId: string }>).map((row) => row.authorId);
    const decision = decideLegacyDm({ title: room.title, organizationId, agents, members, humanAuthorIds });
    if (decision.action === "channel" || existingPair.get(decision.pairKey)) {
      asChannel.run(room.id);
      continue;
    }
    if (decision.action === "agent") {
      asAgentDm.run(
        organizationId,
        decision.agentName,
        JSON.stringify([decision.userId]),
        decision.userId,
        decision.agentId,
        decision.pairKey,
        room.id,
      );
      continue;
    }
    asUserDm.run(
      organizationId,
      decision.title,
      JSON.stringify(decision.userIds),
      decision.userIds[0],
      decision.userIds[1],
      decision.pairKey,
      room.id,
    );
  }
}

function migrateProjectGroups(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS project_groups (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      name TEXT NOT NULL,
      position INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
  ensureColumn(sqlite, "projects", "group_id", "ALTER TABLE projects ADD COLUMN group_id TEXT");
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS project_groups_org ON project_groups(organization_id);
    CREATE UNIQUE INDEX IF NOT EXISTS project_groups_org_name ON project_groups(organization_id, name);
    CREATE INDEX IF NOT EXISTS projects_group ON projects(group_id);
  `);
}

function ensureOrgAdmins(sqlite: Database.Database): void {
  const orgs = sqlite.prepare(`SELECT id, created_by_user_id FROM organizations`).all() as Array<{
    id: string;
    created_by_user_id: string;
  }>;
  const hasAdmin = sqlite.prepare(
    `SELECT 1 FROM organization_members WHERE organization_id = ? AND role IN ('owner', 'admin') LIMIT 1`,
  );
  const creatorMember = sqlite.prepare(
    `SELECT id FROM organization_members WHERE organization_id = ? AND user_id = ? LIMIT 1`,
  );
  const oldestMember = sqlite.prepare(
    `SELECT id FROM organization_members WHERE organization_id = ? ORDER BY created_at ASC, id ASC LIMIT 1`,
  );
  const promote = sqlite.prepare(`UPDATE organization_members SET role = 'owner' WHERE id = ?`);

  for (const org of orgs) {
    if (hasAdmin.get(org.id)) continue;
    const creator = creatorMember.get(org.id, org.created_by_user_id) as { id: string } | undefined;
    if (creator) {
      promote.run(creator.id);
      continue;
    }
    const oldest = oldestMember.get(org.id) as { id: string } | undefined;
    if (oldest) promote.run(oldest.id);
  }
}

function runStep(sqlite: Database.Database, id: SchemaMigrationId): void {
  if (id === "001_create_tables") sqlite.exec(CREATE_TABLES_SQL);
  else if (id === "002_add_columns") addColumns(sqlite);
  else if (id === "003_backfill") backfill(sqlite);
  else if (id === "004_indexes_and_constraints") applyConstraints(sqlite);
  else if (id === "005_session_organization") bindSessionOrganizations(sqlite);
  else if (id === "006_repair_memberships") repairMemberships(sqlite);
  else if (id === "007_user_local_paths") migrateUserLocalPaths(sqlite);
  else if (id === "008_private_dms") migratePrivateDms(sqlite);
  else if (id === "009_org_admins") ensureOrgAdmins(sqlite);
  else if (id === "010_project_groups") migrateProjectGroups(sqlite);
  else if (id === "011_approval_push_binding") bindApprovalPush(sqlite);
  else if (id === "012_agent_run_identity") bindAgentRunIdentity(sqlite);
  else if (id === "013_last_activity") migrateLastActivity(sqlite);
  else bindCardReviewReady(sqlite);
}

function bindApprovalPush(sqlite: Database.Database): void {
  ensureColumn(sqlite, "approval_requests", "branch_name", "ALTER TABLE approval_requests ADD COLUMN branch_name TEXT");
  ensureColumn(sqlite, "approval_requests", "diff_fingerprint", "ALTER TABLE approval_requests ADD COLUMN diff_fingerprint TEXT");
}

function bindAgentRunIdentity(sqlite: Database.Database): void {
  ensureColumn(sqlite, "agent_runs", "handle", "ALTER TABLE agent_runs ADD COLUMN handle TEXT");
  ensureColumn(sqlite, "agent_runs", "display_name", "ALTER TABLE agent_runs ADD COLUMN display_name TEXT");
  ensureColumn(sqlite, "agent_runs", "parent_message_id", "ALTER TABLE agent_runs ADD COLUMN parent_message_id TEXT");
}

function migrateLastActivity(sqlite: Database.Database): void {
  ensureColumn(sqlite, "cards", "last_activity_at", "ALTER TABLE cards ADD COLUMN last_activity_at INTEGER NOT NULL DEFAULT 0");
  ensureColumn(sqlite, "rooms", "last_activity_at", "ALTER TABLE rooms ADD COLUMN last_activity_at INTEGER NOT NULL DEFAULT 0");
  sqlite.exec(`
    UPDATE cards
    SET last_activity_at = MAX(
      updated_at,
      created_at,
      COALESCE((SELECT MAX(created_at) FROM messages WHERE messages.room_id = cards.room_id), 0),
      COALESCE((
        SELECT MAX(COALESCE(finished_at, started_at, created_at))
        FROM agent_runs
        WHERE agent_runs.card_id = cards.id OR agent_runs.room_id = cards.room_id
      ), 0)
    );

    UPDATE rooms
    SET last_activity_at = MAX(
      updated_at,
      created_at,
      COALESCE((SELECT MAX(created_at) FROM messages WHERE messages.room_id = rooms.id), 0),
      COALESCE((
        SELECT MAX(COALESCE(finished_at, started_at, created_at))
        FROM agent_runs
        WHERE agent_runs.room_id = rooms.id
      ), 0),
      COALESCE((SELECT last_activity_at FROM cards WHERE cards.id = rooms.card_id), 0)
    );

    CREATE INDEX IF NOT EXISTS cards_project_activity ON cards(project_id, last_activity_at);
    CREATE INDEX IF NOT EXISTS cards_project_status_activity ON cards(project_id, status, last_activity_at);
    CREATE INDEX IF NOT EXISTS rooms_project_kind_activity ON rooms(project_id, kind, last_activity_at);
    CREATE INDEX IF NOT EXISTS agent_runs_card ON agent_runs(card_id);
  `);
}

function bindCardReviewReady(sqlite: Database.Database): void {
  ensureColumn(sqlite, "cards", "review_ready", "ALTER TABLE cards ADD COLUMN review_ready INTEGER NOT NULL DEFAULT 0");
  sqlite.exec(`
    UPDATE cards
    SET review_ready = 1
    WHERE id IN (SELECT card_id FROM approval_requests WHERE status = 'pending')
  `);
}

export function migrate(sqlite: Database.Database): void {
  sqlite.pragma("foreign_keys = OFF");
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    )
  `);

  const applied = new Set(
    (sqlite.prepare(`SELECT id FROM schema_migrations`).all() as Array<{ id: string }>).map((row) => row.id),
  );
  const insert = sqlite.prepare(`INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)`);

  for (const id of SCHEMA_MIGRATION_IDS) {
    if (applied.has(id)) continue;
    const apply = sqlite.transaction(() => {
      runStep(sqlite, id);
      insert.run(id, Date.now());
    });
    apply();
  }

  sqlite.pragma("foreign_keys = ON");
}
