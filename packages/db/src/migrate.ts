import type Database from "better-sqlite3";

const SQL = `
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

CREATE INDEX IF NOT EXISTS organization_members_org ON organization_members(organization_id);
CREATE INDEX IF NOT EXISTS organization_members_user ON organization_members(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS organization_members_org_user ON organization_members(organization_id, user_id);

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

CREATE INDEX IF NOT EXISTS board_columns_project ON board_columns(project_id);
CREATE UNIQUE INDEX IF NOT EXISTS board_columns_project_key ON board_columns(project_id, key);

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

CREATE INDEX IF NOT EXISTS cards_project_status ON cards(project_id, status);
CREATE INDEX IF NOT EXISTS cards_project_external ON cards(project_id, external_key);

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

CREATE INDEX IF NOT EXISTS rooms_project_kind ON rooms(project_id, kind);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  author_type TEXT NOT NULL,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  mentions TEXT NOT NULL DEFAULT '[]',
  agent_run_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS messages_room_created ON messages(room_id, created_at);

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
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS agent_runs_room ON agent_runs(room_id);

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

CREATE INDEX IF NOT EXISTS guardrail_events_run ON guardrail_events(agent_run_id);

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

CREATE INDEX IF NOT EXISTS agent_env_vars_agent ON agent_env_vars(agent_id);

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

CREATE INDEX IF NOT EXISTS agent_memories_agent ON agent_memories(agent_id);
CREATE INDEX IF NOT EXISTS agent_memories_project ON agent_memories(project_id);
CREATE INDEX IF NOT EXISTS agent_memories_org ON agent_memories(organization_id);
CREATE INDEX IF NOT EXISTS agent_memories_tier ON agent_memories(tier);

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

CREATE INDEX IF NOT EXISTS project_agent_roles_project ON project_agent_roles(project_id);
CREATE INDEX IF NOT EXISTS project_agent_roles_agent ON project_agent_roles(agent_id);
CREATE UNIQUE INDEX IF NOT EXISTS project_agent_roles_project_agent ON project_agent_roles(project_id, agent_id);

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

CREATE INDEX IF NOT EXISTS review_comments_card ON review_comments(card_id);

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
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS project_members (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'member',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS project_members_project ON project_members(project_id);
CREATE INDEX IF NOT EXISTS project_members_user ON project_members(user_id);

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

CREATE INDEX IF NOT EXISTS approval_requests_card ON approval_requests(card_id);
CREATE INDEX IF NOT EXISTS approval_requests_status ON approval_requests(status);

CREATE TABLE IF NOT EXISTS message_reactions (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id),
  user_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS message_reactions_message ON message_reactions(message_id);
CREATE UNIQUE INDEX IF NOT EXISTS message_reactions_unique ON message_reactions(message_id, user_id, emoji);

CREATE TABLE IF NOT EXISTS saved_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  message_id TEXT NOT NULL REFERENCES messages(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS saved_messages_user_org ON saved_messages(user_id, organization_id);
CREATE UNIQUE INDEX IF NOT EXISTS saved_messages_user_message ON saved_messages(user_id, message_id);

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

CREATE INDEX IF NOT EXISTS message_attachments_room ON message_attachments(room_id);
CREATE INDEX IF NOT EXISTS message_attachments_message ON message_attachments(message_id);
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
  sqlite.exec(`ALTER TABLE ${table} RENAME TO ${table}_old`);
  sqlite.exec(createSql);
  if (copy.length > 0) {
    sqlite.exec(`INSERT INTO ${table} (${copy.join(", ")}) SELECT ${copy.join(", ")} FROM ${table}_old`);
  }
  sqlite.exec(`DROP TABLE ${table}_old`);
}

function seedBoardColumns(sqlite: Database.Database): void {
  const projects = sqlite.prepare(`SELECT id FROM projects`).all() as Array<{ id: string }>;
  const existing = sqlite.prepare(`SELECT project_id FROM board_columns`);
  const have = new Set((existing.all() as Array<{ project_id: string }>).map((row) => row.project_id));
  const insert = sqlite.prepare(
    `INSERT INTO board_columns (id, project_id, key, label, position, color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const now = Date.now();
  for (const project of projects) {
    if (have.has(project.id)) continue;
    DEFAULT_COLUMNS.forEach((column, index) => {
      insert.run(`bcl_${project.id}_${column.key}`, project.id, column.key, column.label, index, column.color, now);
    });
  }
}

export function migrate(sqlite: Database.Database): void {
  sqlite.pragma("foreign_keys = OFF");
  sqlite.exec(SQL);

  ensureColumn(sqlite, "cards", "pull_request_status", "ALTER TABLE cards ADD COLUMN pull_request_status TEXT");
  ensureColumn(sqlite, "cards", "external_tracker", "ALTER TABLE cards ADD COLUMN external_tracker TEXT");
  ensureColumn(sqlite, "cards", "external_url", "ALTER TABLE cards ADD COLUMN external_url TEXT");
  ensureColumn(sqlite, "cards", "spec", "ALTER TABLE cards ADD COLUMN spec TEXT NOT NULL DEFAULT ''");
  ensureColumn(sqlite, "cards", "plan", "ALTER TABLE cards ADD COLUMN plan TEXT NOT NULL DEFAULT ''");
  sqlite.exec(`UPDATE cards SET spec = '' WHERE spec IS NULL`);
  sqlite.exec(`UPDATE cards SET plan = '' WHERE plan IS NULL`);
  ensureColumn(sqlite, "review_comments", "author_id", "ALTER TABLE review_comments ADD COLUMN author_id TEXT");
  ensureColumn(sqlite, "review_comments", "external_id", "ALTER TABLE review_comments ADD COLUMN external_id TEXT");
  ensureColumn(sqlite, "rooms", "working_dir", "ALTER TABLE rooms ADD COLUMN working_dir TEXT");
  ensureColumn(sqlite, "projects", "organization_id", "ALTER TABLE projects ADD COLUMN organization_id TEXT");
  ensureColumn(sqlite, "agents", "organization_id", "ALTER TABLE agents ADD COLUMN organization_id TEXT");
  ensureColumn(sqlite, "provider_configs", "organization_id", "ALTER TABLE provider_configs ADD COLUMN organization_id TEXT");
  ensureColumn(sqlite, "agent_memories", "organization_id", "ALTER TABLE agent_memories ADD COLUMN organization_id TEXT");
  ensureColumn(sqlite, "users", "active_organization_id", "ALTER TABLE users ADD COLUMN active_organization_id TEXT");
  ensureColumn(sqlite, "messages", "parent_message_id", "ALTER TABLE messages ADD COLUMN parent_message_id TEXT");
  sqlite.exec(`CREATE INDEX IF NOT EXISTS messages_parent ON messages(parent_message_id)`);
  ensureColumn(sqlite, "agents", "avatar_url", "ALTER TABLE agents ADD COLUMN avatar_url TEXT");
  ensureColumn(sqlite, "agent_memories", "tier", "ALTER TABLE agent_memories ADD COLUMN tier TEXT NOT NULL DEFAULT 'memory'");
  ensureColumn(sqlite, "agent_memories", "contributor_type", "ALTER TABLE agent_memories ADD COLUMN contributor_type TEXT");
  ensureColumn(sqlite, "agent_memories", "contributor_id", "ALTER TABLE agent_memories ADD COLUMN contributor_id TEXT");
  ensureColumn(sqlite, "agent_memories", "contributor_name", "ALTER TABLE agent_memories ADD COLUMN contributor_name TEXT");
  sqlite.exec(`UPDATE agent_memories SET tier = 'memory' WHERE tier IS NULL OR tier = ''`);
  sqlite.exec(`CREATE INDEX IF NOT EXISTS agent_memories_tier ON agent_memories(tier)`);
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS project_agent_roles (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      project_id TEXT NOT NULL REFERENCES projects(id),
      agent_id TEXT NOT NULL REFERENCES agents(id),
      role TEXT NOT NULL,
      responsibilities TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
  sqlite.exec(`CREATE INDEX IF NOT EXISTS project_agent_roles_project ON project_agent_roles(project_id)`);
  sqlite.exec(`CREATE INDEX IF NOT EXISTS project_agent_roles_agent ON project_agent_roles(agent_id)`);
  sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS project_agent_roles_project_agent ON project_agent_roles(project_id, agent_id)`);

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
  sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS projects_org_slug ON projects(organization_id, slug)`);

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
  sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS agents_org_handle ON agents(organization_id, handle)`);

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
  sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS provider_configs_org_kind ON provider_configs(organization_id, kind)`);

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

  sqlite.exec(`CREATE INDEX IF NOT EXISTS agent_memories_org ON agent_memories(organization_id)`);
  seedBoardColumns(sqlite);
  sqlite.pragma("foreign_keys = ON");
}
