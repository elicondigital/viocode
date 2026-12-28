import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Postgres twin of the SQLite schema.
 * Column names and nullability match schema.ts so a hosted deployment can
 * move tenants onto Postgres without reshaping the product model.
 * organization_id is the future tenant key. Self-hosted installs leave it null.
 * JSON columns use jsonb here and text in SQLite. The application reads both
 * as parsed values.
 */

export const projects = pgTable("projects", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id"),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  description: text("description").notNull().default(""),
  repoRoot: text("repo_root"),
  gitProvider: text("git_provider"),
  gitRemote: text("git_remote"),
  issueTracker: text("issue_tracker").notNull().default("native"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
});

export const cards = pgTable(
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
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [index("cards_project_status").on(table.projectId, table.status)],
);

export const rooms = pgTable(
  "rooms",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    cardId: text("card_id").references(() => cards.id),
    participantIds: jsonb("participant_ids").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [index("rooms_project_kind").on(table.projectId, table.kind)],
);

export const messages = pgTable(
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
    mentions: jsonb("mentions").$type<Array<{ handle: string; kind: string; adapterId: string | null }>>().notNull().default([]),
    agentRunId: text("agent_run_id"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [index("messages_room_created").on(table.roomId, table.createdAt)],
);

export const agentRuns = pgTable(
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
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [index("agent_runs_room").on(table.roomId)],
);

export const guardrailEvents = pgTable(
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
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [index("guardrail_events_run").on(table.agentRunId)],
);

export const postgresSchema = {
  projects,
  cards,
  rooms,
  messages,
  agentRuns,
  guardrailEvents,
};
