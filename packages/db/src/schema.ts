import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id"),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  description: text("description").notNull().default(""),
  repoRoot: text("repo_root"),
  gitProvider: text("git_provider"),
  gitRemote: text("git_remote"),
  issueTracker: text("issue_tracker").notNull().default("native"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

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
    status: text("status").notNull().default("backlog"),
    externalKey: text("external_key"),
    branchName: text("branch_name").notNull(),
    worktreePath: text("worktree_path").notNull(),
    pullRequestUrl: text("pull_request_url"),
    pullRequestNumber: integer("pull_request_number"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("cards_project_status").on(table.projectId, table.status)],
);

export const rooms = sqliteTable(
  "rooms",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    cardId: text("card_id").references(() => cards.id),
    participantIds: text("participant_ids").notNull().default("[]"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("rooms_project_kind").on(table.projectId, table.kind)],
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
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("messages_room_created").on(table.roomId, table.createdAt)],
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
  },
  (table) => [index("agent_runs_room").on(table.roomId)],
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

export const sqliteSchema = {
  projects,
  cards,
  rooms,
  messages,
  agentRuns,
  guardrailEvents,
};
