import type { Sql, TransactionSql } from "postgres";
import { decideLegacyDm } from "./private-dms.js";
import { SCHEMA_MIGRATION_IDS } from "./schema-migrations.js";

/**
 * Fresh installs create the current table shapes. Existing databases keep their
 * older tables because CREATE TABLE IF NOT EXISTS is a no-op, so later steps
 * add columns, backfill tenants, and only then create indexes that need those
 * columns.
 */
const CREATE_TABLES_SQL = `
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

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  author_type TEXT NOT NULL,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  mentions JSONB NOT NULL DEFAULT '[]'::jsonb,
  agent_run_id TEXT,
  parent_message_id TEXT,
  created_at TIMESTAMPTZ NOT NULL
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
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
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
  created_at TIMESTAMPTZ NOT NULL
);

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
  organization_id TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS project_members (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'member',
  created_at TIMESTAMPTZ NOT NULL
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

CREATE TABLE IF NOT EXISTS message_reactions (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id),
  user_id TEXT NOT NULL,
  emoji TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS saved_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  message_id TEXT NOT NULL REFERENCES messages(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  created_at TIMESTAMPTZ NOT NULL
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
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS user_project_paths (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  local_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS user_room_paths (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  local_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
`;

const ADD_COLUMNS_SQL = `
ALTER TABLE cards ADD COLUMN IF NOT EXISTS pull_request_status TEXT;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS external_tracker TEXT;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS external_url TEXT;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS spec TEXT NOT NULL DEFAULT '';
ALTER TABLE cards ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT '';
ALTER TABLE review_comments ADD COLUMN IF NOT EXISTS author_id TEXT;
ALTER TABLE review_comments ADD COLUMN IF NOT EXISTS external_id TEXT;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS working_dir TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS organization_id TEXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS organization_id TEXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE provider_configs ADD COLUMN IF NOT EXISTS organization_id TEXT;
ALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS organization_id TEXT;
ALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS tier TEXT NOT NULL DEFAULT 'memory';
ALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS contributor_type TEXT;
ALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS contributor_id TEXT;
ALTER TABLE agent_memories ADD COLUMN IF NOT EXISTS contributor_name TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS active_organization_id TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS parent_message_id TEXT;
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS organization_id TEXT NOT NULL DEFAULT '';
`;

const BACKFILL_SQL = `
UPDATE cards SET spec = '' WHERE spec IS NULL;
UPDATE cards SET plan = '' WHERE plan IS NULL;
UPDATE agent_memories SET tier = 'memory' WHERE tier IS NULL OR tier = '';
UPDATE app_settings SET organization_id = '' WHERE organization_id IS NULL;

DO $$
DECLARE
  target_user_id TEXT;
  target_handle TEXT;
  target_name TEXT;
  target_org_id TEXT;
  target_slug TEXT;
  now_ts TIMESTAMPTZ := NOW();
BEGIN
  SELECT id, handle, display_name
    INTO target_user_id, target_handle, target_name
  FROM users
  WHERE id <> 'local'
  ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at ASC
  LIMIT 1;

  IF target_user_id IS NULL THEN
    SELECT id, handle, display_name
      INTO target_user_id, target_handle, target_name
    FROM users
    ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at ASC
    LIMIT 1;
  END IF;

  IF target_user_id IS NULL THEN
    RETURN;
  END IF;

  SELECT o.id
    INTO target_org_id
  FROM organizations o
  JOIN organization_members m ON m.organization_id = o.id
  WHERE m.user_id = target_user_id
    AND o.kind = 'personal'
    AND o.created_by_user_id = target_user_id
  ORDER BY o.created_at ASC
  LIMIT 1;

  IF target_org_id IS NULL THEN
    target_org_id := 'org_migrated_' || substr(md5(target_user_id), 1, 16);
    target_slug := CASE
      WHEN target_user_id = 'local' THEN 'personal-local'
      ELSE 'personal-' || COALESCE(NULLIF(target_handle, ''), 'owner')
    END;
    IF EXISTS (SELECT 1 FROM organizations WHERE slug = target_slug) THEN
      target_slug := target_slug || '-' || substr(md5(target_org_id), 1, 6);
    END IF;

    INSERT INTO organizations (id, name, slug, kind, invite_code, created_by_user_id, created_at, updated_at)
    VALUES (
      target_org_id,
      CASE WHEN target_user_id = 'local' THEN 'Personal' ELSE COALESCE(target_name, 'Owner') || '''s workspace' END,
      target_slug,
      'personal',
      'migrated-' || substr(md5(target_org_id), 1, 10),
      target_user_id,
      now_ts,
      now_ts
    )
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO organization_members (id, organization_id, user_id, role, created_at)
    SELECT
      'omb_migrated_' || substr(md5(target_org_id || target_user_id), 1, 12),
      target_org_id,
      target_user_id,
      'owner',
      now_ts
    WHERE NOT EXISTS (
      SELECT 1 FROM organization_members
      WHERE organization_id = target_org_id AND user_id = target_user_id
    );
  END IF;

  UPDATE projects SET organization_id = target_org_id WHERE organization_id IS NULL;
  UPDATE agents SET organization_id = target_org_id WHERE organization_id IS NULL;
  UPDATE provider_configs SET organization_id = target_org_id WHERE organization_id IS NULL;
  UPDATE agent_memories SET organization_id = target_org_id WHERE organization_id IS NULL;
  UPDATE app_settings SET organization_id = target_org_id WHERE organization_id IS NULL OR organization_id = '';
  UPDATE users
    SET active_organization_id = target_org_id
    WHERE id = target_user_id
      AND (active_organization_id IS NULL OR active_organization_id = '');

  INSERT INTO project_members (id, project_id, user_id, role, created_at)
  SELECT
    'pmb_migrated_' || substr(md5(projects.id || target_user_id), 1, 12),
    projects.id,
    target_user_id,
    'owner',
    now_ts
  FROM projects
  WHERE NOT EXISTS (
    SELECT 1 FROM project_members
    WHERE project_members.project_id = projects.id
      AND project_members.user_id = target_user_id
  );
END $$;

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

const INDEXES_AND_CONSTRAINTS_SQL = `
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

const SESSION_ORGANIZATION_SQL = `
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS organization_id TEXT;
UPDATE sessions
SET organization_id = users.active_organization_id
FROM users
WHERE sessions.user_id = users.id
  AND sessions.organization_id IS NULL
  AND users.active_organization_id IS NOT NULL;
`;

const REPAIR_MEMBERSHIPS_SQL = `
DO $$
DECLARE
  rec RECORD;
  personal_org_id TEXT;
  next_slug TEXT;
  now_ts TIMESTAMPTZ := NOW();
BEGIN
  FOR rec IN
    SELECT id, handle, display_name, active_organization_id
    FROM users
  LOOP
    personal_org_id := NULL;
    SELECT o.id
      INTO personal_org_id
    FROM organizations o
    JOIN organization_members m ON m.organization_id = o.id
    WHERE m.user_id = rec.id
      AND o.kind = 'personal'
      AND o.created_by_user_id = rec.id
    ORDER BY o.created_at ASC
    LIMIT 1;

    IF personal_org_id IS NULL THEN
      personal_org_id := 'org_repair_' || substr(md5(rec.id), 1, 16);
      next_slug := CASE
        WHEN rec.id = 'local' THEN 'personal-local'
        ELSE 'personal-' || COALESCE(NULLIF(rec.handle, ''), 'user')
      END;
      IF EXISTS (SELECT 1 FROM organizations WHERE slug = next_slug) THEN
        next_slug := next_slug || '-' || substr(md5(personal_org_id), 1, 6);
      END IF;

      INSERT INTO organizations (id, name, slug, kind, invite_code, created_by_user_id, created_at, updated_at)
      VALUES (
        personal_org_id,
        CASE WHEN rec.id = 'local' THEN 'Personal' ELSE COALESCE(rec.display_name, 'Owner') || '''s workspace' END,
        next_slug,
        'personal',
        'repair-' || substr(md5(personal_org_id), 1, 10),
        rec.id,
        now_ts,
        now_ts
      )
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO organization_members (id, organization_id, user_id, role, created_at)
      SELECT
        'omb_repair_' || substr(md5(personal_org_id || rec.id), 1, 12),
        personal_org_id,
        rec.id,
        'owner',
        now_ts
      WHERE NOT EXISTS (
        SELECT 1 FROM organization_members
        WHERE organization_id = personal_org_id AND user_id = rec.id
      );
    END IF;

    IF rec.active_organization_id IS NULL
      OR rec.active_organization_id = ''
      OR NOT EXISTS (
        SELECT 1 FROM organization_members
        WHERE user_id = rec.id AND organization_id = rec.active_organization_id
      )
    THEN
      UPDATE users
      SET active_organization_id = personal_org_id, updated_at = now_ts
      WHERE id = rec.id;
    END IF;
  END LOOP;
END $$;

UPDATE sessions
SET organization_id = users.active_organization_id
FROM users
WHERE sessions.user_id = users.id
  AND sessions.organization_id IS NULL
  AND users.active_organization_id IS NOT NULL;
`;

const USER_LOCAL_PATHS_SQL = `
CREATE TABLE IF NOT EXISTS user_project_paths (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  local_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS user_room_paths (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  local_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS user_project_paths_user ON user_project_paths(user_id);
CREATE INDEX IF NOT EXISTS user_project_paths_project ON user_project_paths(project_id);
CREATE UNIQUE INDEX IF NOT EXISTS user_project_paths_user_project ON user_project_paths(user_id, project_id);
CREATE INDEX IF NOT EXISTS user_room_paths_user ON user_room_paths(user_id);
CREATE INDEX IF NOT EXISTS user_room_paths_room ON user_room_paths(room_id);
CREATE UNIQUE INDEX IF NOT EXISTS user_room_paths_user_room ON user_room_paths(user_id, room_id);

INSERT INTO user_project_paths (id, user_id, project_id, local_path, created_at, updated_at)
SELECT
  'upp_migrated_' || substr(md5(owner.user_id || projects.id), 1, 16),
  owner.user_id,
  projects.id,
  btrim(projects.repo_root),
  NOW(),
  NOW()
FROM projects
JOIN LATERAL (
  SELECT user_id
  FROM project_members
  WHERE project_members.project_id = projects.id
  ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at ASC
  LIMIT 1
) owner ON TRUE
WHERE projects.repo_root IS NOT NULL
  AND btrim(projects.repo_root) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM user_project_paths
    WHERE user_project_paths.user_id = owner.user_id
      AND user_project_paths.project_id = projects.id
  );

INSERT INTO user_room_paths (id, user_id, room_id, local_path, created_at, updated_at)
SELECT
  'urp_migrated_' || substr(md5(owner.user_id || rooms.id), 1, 16),
  owner.user_id,
  rooms.id,
  btrim(rooms.working_dir),
  NOW(),
  NOW()
FROM rooms
JOIN LATERAL (
  SELECT user_id
  FROM project_members
  WHERE project_members.project_id = rooms.project_id
  ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at ASC
  LIMIT 1
) owner ON TRUE
WHERE rooms.working_dir IS NOT NULL
  AND btrim(rooms.working_dir) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM user_room_paths
    WHERE user_room_paths.user_id = owner.user_id
      AND user_room_paths.room_id = rooms.id
  );
`;

const PRIVATE_DMS_SQL = `
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS organization_id TEXT;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS dm_user_id TEXT;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS dm_peer_kind TEXT;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS dm_peer_id TEXT;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS dm_pair_key TEXT;
ALTER TABLE rooms ALTER COLUMN project_id DROP NOT NULL;

UPDATE rooms
SET organization_id = projects.organization_id
FROM projects
WHERE rooms.project_id = projects.id
  AND rooms.organization_id IS NULL;

CREATE INDEX IF NOT EXISTS rooms_organization_kind ON rooms(organization_id, kind);
CREATE UNIQUE INDEX IF NOT EXISTS rooms_dm_pair_key ON rooms(dm_pair_key);
`;

const ORG_ADMINS_SQL = `
UPDATE organization_members AS members
SET role = 'owner'
FROM organizations AS orgs
WHERE members.organization_id = orgs.id
  AND members.user_id = orgs.created_by_user_id
  AND NOT EXISTS (
    SELECT 1 FROM organization_members AS admins
    WHERE admins.organization_id = orgs.id
      AND admins.role IN ('owner', 'admin')
  );

UPDATE organization_members AS members
SET role = 'owner'
WHERE members.id IN (
  SELECT DISTINCT ON (organization_id) id
  FROM organization_members
  WHERE organization_id IN (
    SELECT organization_id
    FROM organization_members
    GROUP BY organization_id
    HAVING SUM(CASE WHEN role IN ('owner', 'admin') THEN 1 ELSE 0 END) = 0
  )
  ORDER BY organization_id, created_at ASC, id ASC
);
`;

const PROJECT_GROUPS_SQL = `
CREATE TABLE IF NOT EXISTS project_groups (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE projects ADD COLUMN IF NOT EXISTS group_id TEXT;

CREATE INDEX IF NOT EXISTS project_groups_org ON project_groups(organization_id);
CREATE UNIQUE INDEX IF NOT EXISTS project_groups_org_name ON project_groups(organization_id, name);
CREATE INDEX IF NOT EXISTS projects_group ON projects(group_id);
`;

const APPROVAL_PUSH_BINDING_SQL = `
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS branch_name TEXT;
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS diff_fingerprint TEXT;
`;

const AGENT_RUN_IDENTITY_SQL = `
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS handle TEXT;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS display_name TEXT;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS parent_message_id TEXT;
`;

const LAST_ACTIVITY_SQL = `
ALTER TABLE cards ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ;

UPDATE cards
SET last_activity_at = GREATEST(
  updated_at,
  created_at,
  COALESCE((SELECT MAX(created_at) FROM messages WHERE messages.room_id = cards.room_id), created_at),
  COALESCE((
    SELECT MAX(COALESCE(finished_at, started_at, created_at))
    FROM agent_runs
    WHERE agent_runs.card_id = cards.id OR agent_runs.room_id = cards.room_id
  ), created_at)
);

UPDATE rooms
SET last_activity_at = GREATEST(
  updated_at,
  created_at,
  COALESCE((SELECT MAX(created_at) FROM messages WHERE messages.room_id = rooms.id), created_at),
  COALESCE((
    SELECT MAX(COALESCE(finished_at, started_at, created_at))
    FROM agent_runs
    WHERE agent_runs.room_id = rooms.id
  ), created_at),
  COALESCE((SELECT last_activity_at FROM cards WHERE cards.id = rooms.card_id), created_at)
);

ALTER TABLE cards ALTER COLUMN last_activity_at SET DEFAULT NOW();
ALTER TABLE rooms ALTER COLUMN last_activity_at SET DEFAULT NOW();
ALTER TABLE cards ALTER COLUMN last_activity_at SET NOT NULL;
ALTER TABLE rooms ALTER COLUMN last_activity_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS cards_project_activity ON cards(project_id, last_activity_at);
CREATE INDEX IF NOT EXISTS cards_project_status_activity ON cards(project_id, status, last_activity_at);
CREATE INDEX IF NOT EXISTS rooms_project_kind_activity ON rooms(project_id, kind, last_activity_at);
CREATE INDEX IF NOT EXISTS agent_runs_card ON agent_runs(card_id);
`;

const CARD_REVIEW_READY_SQL = `
ALTER TABLE cards ADD COLUMN IF NOT EXISTS review_ready BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE cards
SET review_ready = TRUE
WHERE id IN (SELECT card_id FROM approval_requests WHERE status = 'pending');
`;

const POSTGRES_STEPS: Record<(typeof SCHEMA_MIGRATION_IDS)[number], string> = {
  "001_create_tables": CREATE_TABLES_SQL,
  "002_add_columns": ADD_COLUMNS_SQL,
  "003_backfill": BACKFILL_SQL,
  "004_indexes_and_constraints": INDEXES_AND_CONSTRAINTS_SQL,
  "005_session_organization": SESSION_ORGANIZATION_SQL,
  "006_repair_memberships": REPAIR_MEMBERSHIPS_SQL,
  "007_user_local_paths": USER_LOCAL_PATHS_SQL,
  "008_private_dms": PRIVATE_DMS_SQL,
  "009_org_admins": ORG_ADMINS_SQL,
  "010_project_groups": PROJECT_GROUPS_SQL,
  "011_approval_push_binding": APPROVAL_PUSH_BINDING_SQL,
  "012_agent_run_identity": AGENT_RUN_IDENTITY_SQL,
  "013_last_activity": LAST_ACTIVITY_SQL,
  "014_card_review_ready": CARD_REVIEW_READY_SQL,
};

/** Concatenated SQL kept for callers that still inspect the bootstrap script. */
export const POSTGRES_MIGRATE_SQL = SCHEMA_MIGRATION_IDS.map((id) => POSTGRES_STEPS[id]).join("\n");

export async function migratePostgres(sql: Sql): Promise<void> {
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const appliedRows = await sql<{ id: string }[]>`SELECT id FROM schema_migrations`;
  const applied = new Set(appliedRows.map((row) => row.id));

  for (const id of SCHEMA_MIGRATION_IDS) {
    if (applied.has(id)) continue;
    await sql.begin(async (tx) => {
      await tx.unsafe(POSTGRES_STEPS[id]);
      if (id === "008_private_dms") await convertLegacyPostgresDms(tx);
      await tx`INSERT INTO schema_migrations (id, applied_at) VALUES (${id}, NOW())`;
    });
  }
}

async function convertLegacyPostgresDms(sql: Sql | TransactionSql): Promise<void> {
  const rooms = await sql<Array<{ id: string; organization_id: string | null; title: string }>>`
    SELECT id, organization_id, title
    FROM rooms
    WHERE kind = 'dm' AND (dm_pair_key IS NULL OR dm_pair_key = '')
  `;
  for (const room of rooms) {
    const organizationId = room.organization_id;
    if (!organizationId) {
      await sql`UPDATE rooms SET kind = 'channel' WHERE id = ${room.id}`;
      continue;
    }
    const agents = await sql<Array<{ id: string; handle: string; name: string }>>`
      SELECT id, handle, name FROM agents WHERE organization_id = ${organizationId}
    `;
    const members = await sql<Array<{ userId: string; handle: string; displayName: string }>>`
      SELECT m.user_id AS "userId", u.handle AS handle, u.display_name AS "displayName"
      FROM organization_members m
      JOIN users u ON u.id = m.user_id
      WHERE m.organization_id = ${organizationId}
    `;
    const authors = await sql<Array<{ authorId: string }>>`
      SELECT DISTINCT author_id AS "authorId"
      FROM messages
      WHERE room_id = ${room.id} AND author_type = 'human'
    `;
    const decision = decideLegacyDm({
      title: room.title,
      organizationId,
      agents,
      members,
      humanAuthorIds: authors.map((row) => row.authorId),
    });
    if (decision.action === "channel") {
      await sql`UPDATE rooms SET kind = 'channel' WHERE id = ${room.id}`;
      continue;
    }
    const taken = await sql<Array<{ id: string }>>`SELECT id FROM rooms WHERE dm_pair_key = ${decision.pairKey}`;
    if (taken.length > 0) {
      await sql`UPDATE rooms SET kind = 'channel' WHERE id = ${room.id}`;
      continue;
    }
    if (decision.action === "agent") {
      await sql`
        UPDATE rooms
        SET organization_id = ${organizationId},
            project_id = NULL,
            kind = 'dm',
            title = ${decision.agentName},
            participant_ids = ${sql.json([decision.userId])},
            dm_user_id = ${decision.userId},
            dm_peer_kind = 'agent',
            dm_peer_id = ${decision.agentId},
            dm_pair_key = ${decision.pairKey}
        WHERE id = ${room.id}
      `;
      continue;
    }
    await sql`
      UPDATE rooms
      SET organization_id = ${organizationId},
          project_id = NULL,
          kind = 'dm',
          title = ${decision.title},
          participant_ids = ${sql.json(decision.userIds)},
          dm_user_id = ${decision.userIds[0]},
          dm_peer_kind = 'user',
          dm_peer_id = ${decision.userIds[1]},
          dm_pair_key = ${decision.pairKey}
      WHERE id = ${room.id}
    `;
  }
}
