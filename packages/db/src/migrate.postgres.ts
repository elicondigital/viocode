export const POSTGRES_MIGRATE_SQL = `
CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  invite_code TEXT NOT NULL,
  created_by_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS organization_members (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  created_at TIMESTAMPTZ NOT NULL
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
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS board_columns (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  position INTEGER NOT NULL,
  color TEXT,
  created_at TIMESTAMPTZ NOT NULL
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
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS cards_project_status ON cards(project_id, status);
CREATE INDEX IF NOT EXISTS cards_project_external ON cards(project_id, external_key);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  card_id TEXT REFERENCES cards(id),
  participant_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  working_dir TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS rooms_project_kind ON rooms(project_id, kind);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  author_type TEXT NOT NULL,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  mentions JSONB NOT NULL DEFAULT '[]'::jsonb,
  agent_run_id TEXT,
  created_at TIMESTAMPTZ NOT NULL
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
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL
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
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS guardrail_events_run ON guardrail_events(agent_run_id);

CREATE TABLE IF NOT EXISTS provider_configs (
  id TEXT PRIMARY KEY,
  organization_id TEXT,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  encrypted_secret TEXT,
  base_url TEXT,
  model TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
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
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_env_vars (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  key TEXT NOT NULL,
  encrypted_value TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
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
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  source_room_id TEXT,
  source_card_id TEXT,
  contributor_type TEXT,
  contributor_id TEXT,
  contributor_name TEXT,
  embedding TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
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
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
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
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS review_comments_card ON review_comments(card_id);

CREATE TABLE IF NOT EXISTS app_settings (
  organization_id TEXT NOT NULL DEFAULT '',
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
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
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'cookie',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS project_members (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'member',
  created_at TIMESTAMPTZ NOT NULL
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
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS project_jira_configs (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  base_url TEXT NOT NULL DEFAULT '',
  auth_mode TEXT NOT NULL DEFAULT 'basic',
  email TEXT,
  encrypted_token TEXT,
  project_key TEXT NOT NULL DEFAULT '',
  jql_filter TEXT,
  sync_direction TEXT NOT NULL DEFAULT 'bidirectional',
  status_mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
  sync_interval_seconds INTEGER NOT NULL DEFAULT 0,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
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
  decided_at TIMESTAMPTZ,
  detail TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS approval_requests_card ON approval_requests(card_id);
CREATE INDEX IF NOT EXISTS approval_requests_status ON approval_requests(status);

CREATE TABLE IF NOT EXISTS message_reactions (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id),
  user_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS message_reactions_message ON message_reactions(message_id);
CREATE UNIQUE INDEX IF NOT EXISTS message_reactions_unique ON message_reactions(message_id, user_id, emoji);

CREATE TABLE IF NOT EXISTS saved_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  message_id TEXT NOT NULL REFERENCES messages(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  created_at TIMESTAMPTZ NOT NULL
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
  created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS message_attachments_room ON message_attachments(room_id);
CREATE INDEX IF NOT EXISTS message_attachments_message ON message_attachments(message_id);

ALTER TABLE cards ADD COLUMN IF NOT EXISTS pull_request_status TEXT;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS external_tracker TEXT;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS external_url TEXT;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS spec TEXT NOT NULL DEFAULT '';
ALTER TABLE cards ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT '';
UPDATE cards SET spec = '' WHERE spec IS NULL;
UPDATE cards SET plan = '' WHERE plan IS NULL;
ALTER TABLE review_comments ADD COLUMN IF NOT EXISTS author_id TEXT;
ALTER TABLE review_comments ADD COLUMN IF NOT EXISTS external_id TEXT;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS working_dir TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS organization_id TEXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS organization_id TEXT;
ALTER TABLE provider_configs ADD COLUMN IF NOT EXISTS organization_id TEXT;
ALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS organization_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS active_organization_id TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS parent_message_id TEXT;
CREATE INDEX IF NOT EXISTS messages_parent ON messages(parent_message_id);
ALTER TABLE agents ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS tier TEXT NOT NULL DEFAULT 'memory';
ALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS contributor_type TEXT;
ALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS contributor_id TEXT;
ALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS contributor_name TEXT;
UPDATE agent_memories SET tier = 'memory' WHERE tier IS NULL OR tier = '';
CREATE INDEX IF NOT EXISTS agent_memories_tier ON agent_memories(tier);
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS organization_id TEXT NOT NULL DEFAULT '';

ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_slug_key;
ALTER TABLE agents DROP CONSTRAINT IF EXISTS agents_handle_key;
ALTER TABLE provider_configs DROP CONSTRAINT IF EXISTS provider_configs_kind_key;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'app_settings' AND constraint_type = 'PRIMARY KEY'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.key_column_usage
    WHERE table_name = 'app_settings' AND column_name = 'organization_id'
      AND constraint_name IN (
        SELECT constraint_name FROM information_schema.table_constraints
        WHERE table_name = 'app_settings' AND constraint_type = 'PRIMARY KEY'
      )
  ) THEN
    ALTER TABLE app_settings DROP CONSTRAINT IF EXISTS app_settings_pkey;
    UPDATE app_settings SET organization_id = '' WHERE organization_id IS NULL;
    ALTER TABLE app_settings ALTER COLUMN organization_id SET DEFAULT '';
    ALTER TABLE app_settings ALTER COLUMN organization_id SET NOT NULL;
    ALTER TABLE app_settings ADD PRIMARY KEY (organization_id, key);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS projects_org_slug ON projects(organization_id, slug);
CREATE UNIQUE INDEX IF NOT EXISTS agents_org_handle ON agents(organization_id, handle);
CREATE UNIQUE INDEX IF NOT EXISTS provider_configs_org_kind ON provider_configs(organization_id, kind);
CREATE INDEX IF NOT EXISTS agent_memories_org ON agent_memories(organization_id);

INSERT INTO board_columns (id, project_id, key, label, position, color, created_at)
SELECT 'bcl_' || projects.id || '_backlog', projects.id, 'backlog', 'Backlog', 0, 'muted', NOW()
FROM projects
WHERE NOT EXISTS (SELECT 1 FROM board_columns WHERE board_columns.project_id = projects.id);

INSERT INTO board_columns (id, project_id, key, label, position, color, created_at)
SELECT 'bcl_' || projects.id || '_in_progress', projects.id, 'in_progress', 'In Progress', 1, 'info', NOW()
FROM projects
WHERE NOT EXISTS (SELECT 1 FROM board_columns WHERE board_columns.project_id = projects.id AND board_columns.key = 'in_progress')
  AND EXISTS (SELECT 1 FROM board_columns WHERE board_columns.project_id = projects.id AND board_columns.key = 'backlog');

INSERT INTO board_columns (id, project_id, key, label, position, color, created_at)
SELECT 'bcl_' || projects.id || '_review', projects.id, 'review', 'Review', 2, 'hold', NOW()
FROM projects
WHERE NOT EXISTS (SELECT 1 FROM board_columns WHERE board_columns.project_id = projects.id AND board_columns.key = 'review')
  AND EXISTS (SELECT 1 FROM board_columns WHERE board_columns.project_id = projects.id AND board_columns.key = 'backlog');

INSERT INTO board_columns (id, project_id, key, label, position, color, created_at)
SELECT 'bcl_' || projects.id || '_done', projects.id, 'done', 'Done', 3, 'ok', NOW()
FROM projects
WHERE NOT EXISTS (SELECT 1 FROM board_columns WHERE board_columns.project_id = projects.id AND board_columns.key = 'done')
  AND EXISTS (SELECT 1 FROM board_columns WHERE board_columns.project_id = projects.id AND board_columns.key = 'backlog');
`;
