import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const organizations = sqliteTable("organizations", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  kind: text("kind").notNull(),
  inviteCode: text("invite_code").notNull(),
  createdByUserId: text("created_by_user_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const organizationMembers = sqliteTable(
  "organization_members",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: text("user_id").notNull(),
    role: text("role").notNull().default("member"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("organization_members_org").on(table.organizationId),
    index("organization_members_user").on(table.userId),
    uniqueIndex("organization_members_org_user").on(table.organizationId, table.userId),
  ],
);

export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id"),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description").notNull().default(""),
    repoRoot: text("repo_root"),
    gitProvider: text("git_provider"),
    gitRemote: text("git_remote"),
    issueTracker: text("issue_tracker").notNull().default("native"),
    groupId: text("group_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("projects_org_slug").on(table.organizationId, table.slug),
    index("projects_group").on(table.groupId),
  ],
);

export const projectGroups = sqliteTable(
  "project_groups",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("project_groups_org").on(table.organizationId),
    uniqueIndex("project_groups_org_name").on(table.organizationId, table.name),
  ],
);

export const boardColumns = sqliteTable(
  "board_columns",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    key: text("key").notNull(),
    label: text("label").notNull(),
    position: integer("position").notNull(),
    color: text("color"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("board_columns_project").on(table.projectId),
    uniqueIndex("board_columns_project_key").on(table.projectId, table.key),
  ],
);

export const cards = sqliteTable(
  "cards",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    roomId: text("room_id"),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    spec: text("spec").notNull().default(""),
    plan: text("plan").notNull().default(""),
    status: text("status").notNull().default("backlog"),
    externalKey: text("external_key"),
    branchName: text("branch_name").notNull(),
    worktreePath: text("worktree_path").notNull(),
    pullRequestUrl: text("pull_request_url"),
    pullRequestNumber: integer("pull_request_number"),
    pullRequestStatus: text("pull_request_status"),
    externalTracker: text("external_tracker"),
    externalUrl: text("external_url"),
    reviewReady: integer("review_ready", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    lastActivityAt: integer("last_activity_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("cards_project_status").on(table.projectId, table.status),
    index("cards_project_external").on(table.projectId, table.externalKey),
    index("cards_project_activity").on(table.projectId, table.lastActivityAt),
    index("cards_project_status_activity").on(table.projectId, table.status, table.lastActivityAt),
  ],
);

export const rooms = sqliteTable(
  "rooms",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id"),
    projectId: text("project_id").references(() => projects.id),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    cardId: text("card_id").references(() => cards.id),
    participantIds: text("participant_ids").notNull().default("[]"),
    workingDir: text("working_dir"),
    dmUserId: text("dm_user_id"),
    dmPeerKind: text("dm_peer_kind"),
    dmPeerId: text("dm_peer_id"),
    dmPairKey: text("dm_pair_key"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    lastActivityAt: integer("last_activity_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("rooms_project_kind").on(table.projectId, table.kind),
    index("rooms_organization_kind").on(table.organizationId, table.kind),
    uniqueIndex("rooms_dm_pair_key").on(table.dmPairKey),
    index("rooms_project_kind_activity").on(table.projectId, table.kind, table.lastActivityAt),
  ],
);

export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    authorType: text("author_type").notNull(),
    authorId: text("author_id").notNull(),
    authorName: text("author_name").notNull(),
    body: text("body").notNull(),
    mentions: text("mentions").notNull().default("[]"),
    agentRunId: text("agent_run_id"),
    parentMessageId: text("parent_message_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("messages_room_created").on(table.roomId, table.createdAt),
    index("messages_parent").on(table.parentMessageId),
  ],
);

export const agentRuns = sqliteTable(
  "agent_runs",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    cardId: text("card_id"),
    adapterId: text("adapter_id").notNull(),
    status: text("status").notNull(),
    prompt: text("prompt").notNull(),
    output: text("output").notNull().default(""),
    stepCount: integer("step_count").notNull().default(0),
    tokenCount: integer("token_count").notNull().default(0),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    handle: text("handle"),
    displayName: text("display_name"),
    parentMessageId: text("parent_message_id"),
  },
  (table) => [index("agent_runs_room").on(table.roomId), index("agent_runs_card").on(table.cardId)],
);

export const guardrailEvents = sqliteTable(
  "guardrail_events",
  {
    id: text("id").primaryKey(),
    agentRunId: text("agent_run_id")
      .notNull()
      .references(() => agentRuns.id),
    cardId: text("card_id"),
    kind: text("kind").notNull(),
    decision: text("decision").notNull(),
    subject: text("subject").notNull().default(""),
    detail: text("detail").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("guardrail_events_run").on(table.agentRunId)],
);

export const providerConfigs = sqliteTable(
  "provider_configs",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id"),
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    encryptedSecret: text("encrypted_secret"),
    baseUrl: text("base_url"),
    model: text("model"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [uniqueIndex("provider_configs_org_kind").on(table.organizationId, table.kind)],
);

export const agents = sqliteTable(
  "agents",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id"),
    name: text("name").notNull(),
    handle: text("handle").notNull(),
    provider: text("provider").notNull(),
    model: text("model"),
    instructions: text("instructions").notNull().default(""),
    avatarUrl: text("avatar_url"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [uniqueIndex("agents_org_handle").on(table.organizationId, table.handle)],
);

export const agentEnvVars = sqliteTable(
  "agent_env_vars",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    key: text("key").notNull(),
    encryptedValue: text("encrypted_value").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("agent_env_vars_agent").on(table.agentId)],
);

export const agentMemories = sqliteTable(
  "agent_memories",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id"),
    agentId: text("agent_id").references(() => agents.id),
    projectId: text("project_id").references(() => projects.id),
    scope: text("scope").notNull().default("agent"),
    tier: text("tier").notNull().default("memory"),
    text: text("text").notNull(),
    tags: text("tags").notNull().default("[]"),
    metadata: text("metadata").notNull().default("{}"),
    sourceRoomId: text("source_room_id"),
    sourceCardId: text("source_card_id"),
    contributorType: text("contributor_type"),
    contributorId: text("contributor_id"),
    contributorName: text("contributor_name"),
    embedding: text("embedding"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("agent_memories_agent").on(table.agentId),
    index("agent_memories_project").on(table.projectId),
    index("agent_memories_org").on(table.organizationId),
    index("agent_memories_tier").on(table.tier),
  ],
);

export const projectAgentRoles = sqliteTable(
  "project_agent_roles",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    role: text("role").notNull(),
    responsibilities: text("responsibilities").notNull().default(""),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("project_agent_roles_project").on(table.projectId),
    index("project_agent_roles_agent").on(table.agentId),
    uniqueIndex("project_agent_roles_project_agent").on(table.projectId, table.agentId),
  ],
);

export const reviewComments = sqliteTable(
  "review_comments",
  {
    id: text("id").primaryKey(),
    cardId: text("card_id")
      .notNull()
      .references(() => cards.id),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    filePath: text("file_path").notNull(),
    line: integer("line").notNull(),
    side: text("side").notNull().default("new"),
    body: text("body").notNull(),
    authorName: text("author_name").notNull(),
    authorId: text("author_id"),
    messageId: text("message_id"),
    externalId: text("external_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("review_comments_card").on(table.cardId)],
);

export const appSettings = sqliteTable(
  "app_settings",
  {
    organizationId: text("organization_id").notNull().default(""),
    key: text("key").notNull(),
    value: text("value").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.key] })],
);

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  handle: text("handle").notNull().unique(),
  displayName: text("display_name").notNull(),
  passwordHash: text("password_hash").notNull(),
  passwordSalt: text("password_salt").notNull(),
  role: text("role").notNull().default("member"),
  activeOrganizationId: text("active_organization_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    tokenHash: text("token_hash").notNull().unique(),
    kind: text("kind").notNull().default("cookie"),
    organizationId: text("organization_id"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("sessions_user").on(table.userId)],
);

export const projectMembers = sqliteTable(
  "project_members",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role").notNull().default("member"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("project_members_project").on(table.projectId), index("project_members_user").on(table.userId)],
);

export const projectGitIntegrations = sqliteTable("project_git_integrations", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id),
  provider: text("provider").notNull(),
  baseUrl: text("base_url"),
  owner: text("owner").notNull(),
  repo: text("repo").notNull(),
  defaultBaseBranch: text("default_base_branch").notNull().default("main"),
  username: text("username"),
  encryptedToken: text("encrypted_token"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const projectJiraConfigs = sqliteTable("project_jira_configs", {
  projectId: text("project_id")
    .primaryKey()
    .references(() => projects.id),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  baseUrl: text("base_url").notNull().default(""),
  authMode: text("auth_mode").notNull().default("basic"),
  email: text("email"),
  encryptedToken: text("encrypted_token"),
  projectKey: text("project_key").notNull().default(""),
  jqlFilter: text("jql_filter"),
  syncDirection: text("sync_direction").notNull().default("bidirectional"),
  statusMapping: text("status_mapping").notNull().default("{}"),
  syncIntervalSeconds: integer("sync_interval_seconds").notNull().default(0),
  lastSyncedAt: integer("last_synced_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const approvalRequests = sqliteTable(
  "approval_requests",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    cardId: text("card_id")
      .notNull()
      .references(() => cards.id),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    agentRunId: text("agent_run_id"),
    action: text("action").notNull().default("push_and_pr"),
    status: text("status").notNull().default("pending"),
    requestedBy: text("requested_by"),
    decidedBy: text("decided_by"),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    detail: text("detail").notNull().default(""),
    branchName: text("branch_name"),
    diffFingerprint: text("diff_fingerprint"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("approval_requests_card").on(table.cardId), index("approval_requests_status").on(table.status)],
);

export const messageReactions = sqliteTable(
  "message_reactions",
  {
    id: text("id").primaryKey(),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id),
    userId: text("user_id").notNull(),
    emoji: text("emoji").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("message_reactions_message").on(table.messageId),
    uniqueIndex("message_reactions_unique").on(table.messageId, table.userId, table.emoji),
  ],
);

export const savedMessages = sqliteTable(
  "saved_messages",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    organizationId: text("organization_id").notNull(),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("saved_messages_user_org").on(table.userId, table.organizationId),
    uniqueIndex("saved_messages_user_message").on(table.userId, table.messageId),
  ],
);

export const userProjectPaths = sqliteTable(
  "user_project_paths",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    localPath: text("local_path").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("user_project_paths_user").on(table.userId),
    index("user_project_paths_project").on(table.projectId),
    uniqueIndex("user_project_paths_user_project").on(table.userId, table.projectId),
  ],
);

export const userRoomPaths = sqliteTable(
  "user_room_paths",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    localPath: text("local_path").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("user_room_paths_user").on(table.userId),
    index("user_room_paths_room").on(table.roomId),
    uniqueIndex("user_room_paths_user_room").on(table.userId, table.roomId),
  ],
);

export const messageAttachments = sqliteTable(
  "message_attachments",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    messageId: text("message_id"),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storagePath: text("storage_path").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("message_attachments_room").on(table.roomId), index("message_attachments_message").on(table.messageId)],
);

export const sqliteSchema = {
  organizations,
  organizationMembers,
  projects,
  projectGroups,
  boardColumns,
  cards,
  rooms,
  messages,
  agentRuns,
  guardrailEvents,
  providerConfigs,
  agents,
  agentEnvVars,
  agentMemories,
  projectAgentRoles,
  reviewComments,
  appSettings,
  users,
  sessions,
  projectMembers,
  projectGitIntegrations,
  projectJiraConfigs,
  approvalRequests,
  messageReactions,
  savedMessages,
  messageAttachments,
  userProjectPaths,
  userRoomPaths,
};
