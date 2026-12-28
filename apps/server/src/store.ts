import {
  postgresSchema,
  sqliteSchema,
  type DatabaseHandle,
} from "@viocode/db";
import {
  CARD_STATUSES,
  CARD_STATUS_LABELS,
  createId,
  planWorktree,
  slugify,
  type AgentEnvVar,
  type AgentMemory,
  type AgentProfile,
  type AgentRun,
  type AgentRunStatus,
  type AppSettings,
  type ApprovalRequest,
  type ApprovalStatus,
  type Board,
  type Card,
  type CardStatus,
  type CreateAgentInput,
  type CreateCardInput,
  type CreateMemoryInput,
  type CreateProjectInput,
  type CreateReviewCommentInput,
  type CreateRoomInput,
  type GitProviderId,
  type GitSyncDirection,
  type GuardrailEvent,
  type IssueTrackerId,
  type JiraAuthMode,
  type MemoryScope,
  type MentionRef,
  type Message,
  type Project,
  type ProjectGitIntegration,
  type ProjectJiraConfig,
  type PromoteRoomInput,
  type ProviderConfig,
  type ProviderKind,
  type ReviewComment,
  type Room,
  type RoomKind,
  type UpdateAgentInput,
  type UpdateCardInput,
  type UpdateProjectInput,
  type UpdateSettingsInput,
  type UpsertGitIntegrationInput,
  type UpsertJiraConfigInput,
  type UpsertProviderInput,
  type UserAccount,
  type UserRole,
} from "@viocode/core";
import { and, asc, eq } from "drizzle-orm";
import { asJson, isUniqueViolation, many, one, run } from "./query.js";

export class StoreError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "StoreError";
  }
}

const LOCAL_PARTICIPANT = "local";

function iso(value: Date | string | number): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}

function isoOrNull(value: Date | string | number | null): string | null {
  return value ? iso(value) : null;
}

function asStatus(value: string): CardStatus {
  return (CARD_STATUSES as readonly string[]).includes(value) ? (value as CardStatus) : "backlog";
}

function asKind(value: string): RoomKind {
  if (value === "card" || value === "channel" || value === "dm") return value;
  return "channel";
}

function asGitProvider(value: string | null): GitProviderId | null {
  if (value === "github" || value === "bitbucket-cloud" || value === "bitbucket-server") return value;
  return null;
}

function asTracker(value: string): IssueTrackerId {
  return value === "jira" ? "jira" : "native";
}

function asRunStatus(value: string): AgentRunStatus {
  if (
    value === "queued" ||
    value === "running" ||
    value === "awaiting_approval" ||
    value === "succeeded" ||
    value === "failed" ||
    value === "cancelled"
  ) {
    return value;
  }
  return "failed";
}

function asProviderKind(value: string): ProviderKind {
  if (
    value === "cli-claude" ||
    value === "cli-codex" ||
    value === "cli-opencode" ||
    value === "api-anthropic" ||
    value === "api-openai" ||
    value === "api-openrouter"
  ) {
    return value;
  }
  return "api-openai";
}

function asScope(value: string): MemoryScope {
  return value === "project" ? "project" : "agent";
}

function normalizeHandle(handle: string): string {
  return handle.trim().replace(/^@/, "").toLowerCase();
}

type Tables = typeof sqliteSchema;

export class Store {
  constructor(private readonly handle: DatabaseHandle) {}

  private get dialect(): "sqlite" | "postgres" {
    return this.handle.dialect;
  }

  private get db(): any {
    return this.handle.db;
  }

  private t(): Tables {
    return (this.handle.dialect === "sqlite" ? sqliteSchema : postgresSchema) as Tables;
  }

  async listProjects(): Promise<Project[]> {
    const { projects } = this.t();
    const rows = await many<typeof projects.$inferSelect>(this.dialect, this.db.select().from(projects).orderBy(asc(projects.createdAt)));
    return rows.map((row) => this.toProject(row));
  }

  async getProject(id: string): Promise<Project | null> {
    const { projects } = this.t();
    const row = await one<typeof projects.$inferSelect>(this.dialect, this.db.select().from(projects).where(eq(projects.id, id)));
    return row ? this.toProject(row) : null;
  }

  async createProject(input: CreateProjectInput): Promise<Project> {
    const { projects } = this.t();
    const now = new Date();
    const id = createId("prj");
    try {
      await run(
        this.dialect,
        this.db.insert(projects).values({
          id,
          organizationId: null,
          name: input.name,
          slug: input.slug ?? slugify(input.name),
          description: input.description ?? "",
          repoRoot: input.repoRoot ?? null,
          gitProvider: input.gitProvider ?? null,
          gitRemote: input.gitRemote ?? null,
          issueTracker: input.issueTracker ?? "native",
          createdAt: now,
          updatedAt: now,
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new StoreError(409, "conflict", "A project with that slug already exists.");
      throw error;
    }
    const project = await this.getProject(id);
    if (!project) throw new Error("Project insert failed");
    return project;
  }

  async updateProject(id: string, patch: UpdateProjectInput): Promise<Project> {
    const existing = await this.getProject(id);
    if (!existing) throw new StoreError(404, "not_found", "Project not found.");
    const { projects } = this.t();
    await run(
      this.dialect,
      this.db
        .update(projects)
        .set({
          name: patch.name ?? existing.name,
          description: patch.description ?? existing.description,
          repoRoot: patch.repoRoot === undefined ? existing.repoRoot : patch.repoRoot,
          gitProvider: patch.gitProvider === undefined ? existing.gitProvider : patch.gitProvider,
          gitRemote: patch.gitRemote === undefined ? existing.gitRemote : patch.gitRemote,
          issueTracker: patch.issueTracker ?? existing.issueTracker,
          updatedAt: new Date(),
        })
        .where(eq(projects.id, id)),
    );
    const project = await this.getProject(id);
    if (!project) throw new Error("Project update failed");
    return project;
  }

  async listCards(projectId: string): Promise<Card[]> {
    const { cards } = this.t();
    const rows = await many<typeof cards.$inferSelect>(
      this.dialect,
      this.db.select().from(cards).where(eq(cards.projectId, projectId)).orderBy(asc(cards.createdAt)),
    );
    return rows.map((row) => this.toCard(row));
  }

  async getCard(id: string): Promise<Card | null> {
    const { cards } = this.t();
    const row = await one<typeof cards.$inferSelect>(this.dialect, this.db.select().from(cards).where(eq(cards.id, id)));
    return row ? this.toCard(row) : null;
  }

  async createCard(input: CreateCardInput): Promise<Card> {
    if (!(await this.getProject(input.projectId))) throw new StoreError(404, "not_found", "Project not found.");
    const now = new Date();
    const cardId = createId("crd");
    const roomId = createId("rom");
    const plan = planWorktree(cardId, input.title);
    const { cards, rooms } = this.t();
    await this.transaction(async (tx) => {
      await run(
        this.dialect,
        tx.insert(cards).values({
          id: cardId,
          projectId: input.projectId,
          roomId,
          title: input.title,
          body: input.body ?? "",
          status: input.status ?? "backlog",
          externalKey: null,
          branchName: plan.branchName,
          worktreePath: plan.worktreePath,
          pullRequestUrl: null,
          pullRequestNumber: null,
          pullRequestStatus: null,
          externalTracker: null,
          externalUrl: null,
          createdAt: now,
          updatedAt: now,
        }),
      );
      await run(
        this.dialect,
        tx.insert(rooms).values({
          id: roomId,
          projectId: input.projectId,
          kind: "card",
          title: input.title,
          cardId,
          participantIds: this.jsonValue([LOCAL_PARTICIPANT]),
          createdAt: now,
          updatedAt: now,
        }),
      );
    });
    const card = await this.getCard(cardId);
    if (!card) throw new Error("Card insert failed");
    return card;
  }

  async updateCard(id: string, patch: UpdateCardInput): Promise<Card> {
    const existing = await this.getCard(id);
    if (!existing) throw new StoreError(404, "not_found", "Card not found.");
    const { cards, rooms } = this.t();
    await run(
      this.dialect,
      this.db
        .update(cards)
        .set({
          title: patch.title ?? existing.title,
          body: patch.body ?? existing.body,
          status: patch.status ?? existing.status,
          externalKey: patch.externalKey === undefined ? existing.externalKey : patch.externalKey,
          pullRequestUrl: patch.pullRequestUrl === undefined ? existing.pullRequestUrl : patch.pullRequestUrl,
          pullRequestNumber: patch.pullRequestNumber === undefined ? existing.pullRequestNumber : patch.pullRequestNumber,
          pullRequestStatus: patch.pullRequestStatus === undefined ? existing.pullRequestStatus : patch.pullRequestStatus,
          externalTracker: patch.externalTracker === undefined ? existing.externalTracker : patch.externalTracker,
          externalUrl: patch.externalUrl === undefined ? existing.externalUrl : patch.externalUrl,
          updatedAt: new Date(),
        })
        .where(eq(cards.id, id)),
    );
    if (patch.title) {
      await run(this.dialect, this.db.update(rooms).set({ title: patch.title, updatedAt: new Date() }).where(eq(rooms.id, existing.roomId)));
    }
    const card = await this.getCard(id);
    if (!card) throw new Error("Card update failed");
    return card;
  }

  async board(projectId: string): Promise<Board> {
    const project = await this.getProject(projectId);
    if (!project) throw new StoreError(404, "not_found", "Project not found.");
    const items = await this.listCards(projectId);
    return {
      project,
      columns: CARD_STATUSES.map((status) => ({
        id: status,
        title: CARD_STATUS_LABELS[status],
        cards: items.filter((card) => card.status === status),
      })),
    };
  }

  async listRooms(projectId: string, kind?: RoomKind): Promise<Room[]> {
    const { rooms } = this.t();
    const rows = kind
      ? await many<typeof rooms.$inferSelect>(
          this.dialect,
          this.db
            .select()
            .from(rooms)
            .where(and(eq(rooms.projectId, projectId), eq(rooms.kind, kind)))
            .orderBy(asc(rooms.createdAt)),
        )
      : await many<typeof rooms.$inferSelect>(
          this.dialect,
          this.db.select().from(rooms).where(eq(rooms.projectId, projectId)).orderBy(asc(rooms.createdAt)),
        );
    return rows.map((row) => this.toRoom(row));
  }

  async getRoom(id: string): Promise<Room | null> {
    const { rooms } = this.t();
    const row = await one<typeof rooms.$inferSelect>(this.dialect, this.db.select().from(rooms).where(eq(rooms.id, id)));
    return row ? this.toRoom(row) : null;
  }

  async createRoom(input: CreateRoomInput): Promise<Room> {
    if (!(await this.getProject(input.projectId))) throw new StoreError(404, "not_found", "Project not found.");
    const now = new Date();
    const id = createId("rom");
    const { rooms } = this.t();
    await run(
      this.dialect,
      this.db.insert(rooms).values({
        id,
        projectId: input.projectId,
        kind: input.kind,
        title: input.title,
        cardId: null,
        participantIds: this.jsonValue([LOCAL_PARTICIPANT]),
        createdAt: now,
        updatedAt: now,
      }),
    );
    const room = await this.getRoom(id);
    if (!room) throw new Error("Room insert failed");
    return room;
  }

  async promoteRoom(roomId: string, input: PromoteRoomInput): Promise<{ card: Card; room: Room }> {
    const existing = await this.getRoom(roomId);
    if (!existing) throw new StoreError(404, "not_found", "Room not found.");
    if (existing.kind === "card") throw new StoreError(409, "conflict", "Room is already a card.");
    const now = new Date();
    const cardId = createId("crd");
    const title = input.title ?? existing.title;
    const plan = planWorktree(cardId, title);
    const { cards, rooms } = this.t();
    await this.transaction(async (tx) => {
      await run(
        this.dialect,
        tx.insert(cards).values({
          id: cardId,
          projectId: existing.projectId,
          roomId: existing.id,
          title,
          body: "",
          status: input.status ?? "backlog",
          externalKey: null,
          branchName: plan.branchName,
          worktreePath: plan.worktreePath,
          pullRequestUrl: null,
          pullRequestNumber: null,
          pullRequestStatus: null,
          externalTracker: null,
          externalUrl: null,
          createdAt: now,
          updatedAt: now,
        }),
      );
      await run(this.dialect, tx.update(rooms).set({ kind: "card", cardId, title, updatedAt: now }).where(eq(rooms.id, existing.id)));
    });
    const card = await this.getCard(cardId);
    const room = await this.getRoom(existing.id);
    if (!card || !room) throw new Error("Promote failed");
    return { card, room };
  }

  async listMessages(roomId: string): Promise<Message[]> {
    const { messages } = this.t();
    const rows = await many<typeof messages.$inferSelect>(
      this.dialect,
      this.db.select().from(messages).where(eq(messages.roomId, roomId)).orderBy(asc(messages.createdAt)),
    );
    return rows.map((row) => this.toMessage(row));
  }

  async addMessage(input: {
    roomId: string;
    authorType: Message["authorType"];
    authorId: string;
    authorName: string;
    body: string;
    mentions?: MentionRef[];
    agentRunId?: string | null;
    createdAt?: Date;
  }): Promise<Message> {
    const { messages } = this.t();
    const id = createId("msg");
    const createdAt = input.createdAt ?? new Date();
    await run(
      this.dialect,
      this.db.insert(messages).values({
        id,
        roomId: input.roomId,
        authorType: input.authorType,
        authorId: input.authorId,
        authorName: input.authorName,
        body: input.body,
        mentions: this.jsonValue(input.mentions ?? []),
        agentRunId: input.agentRunId ?? null,
        createdAt,
      }),
    );
    const message = await one<typeof messages.$inferSelect>(this.dialect, this.db.select().from(messages).where(eq(messages.id, id)));
    if (!message) throw new Error("Message insert failed");
    return this.toMessage(message);
  }

  async createAgentRun(input: {
    roomId: string;
    cardId: string | null;
    adapterId: string;
    prompt: string;
    status?: AgentRunStatus;
  }): Promise<AgentRun> {
    const { agentRuns } = this.t();
    const now = new Date();
    const id = createId("run");
    await run(
      this.dialect,
      this.db.insert(agentRuns).values({
        id,
        roomId: input.roomId,
        cardId: input.cardId,
        adapterId: input.adapterId,
        status: input.status ?? "running",
        prompt: input.prompt,
        output: "",
        stepCount: 0,
        tokenCount: 0,
        startedAt: now,
        finishedAt: null,
        createdAt: now,
      }),
    );
    const created = await this.getAgentRun(id);
    if (!created) throw new Error("Run insert failed");
    return created;
  }

  async updateAgentRun(
    id: string,
    patch: {
      status: AgentRunStatus;
      output: string;
      stepCount?: number;
      tokenCount?: number;
    },
  ): Promise<AgentRun> {
    const { agentRuns } = this.t();
    await run(
      this.dialect,
      this.db
        .update(agentRuns)
        .set({
          status: patch.status,
          output: patch.output,
          stepCount: patch.stepCount ?? 0,
          tokenCount: patch.tokenCount ?? 0,
          finishedAt: new Date(),
        })
        .where(eq(agentRuns.id, id)),
    );
    const updated = await this.getAgentRun(id);
    if (!updated) throw new Error("Run update failed");
    return updated;
  }

  async getAgentRun(id: string): Promise<AgentRun | null> {
    const { agentRuns } = this.t();
    const row = await one<typeof agentRuns.$inferSelect>(this.dialect, this.db.select().from(agentRuns).where(eq(agentRuns.id, id)));
    return row ? this.toRun(row) : null;
  }

  async addGuardrailEvent(input: {
    agentRunId: string;
    cardId: string | null;
    kind: string;
    decision: GuardrailEvent["decision"];
    subject: string;
    detail: string;
  }): Promise<GuardrailEvent> {
    const { guardrailEvents } = this.t();
    const id = createId("evt");
    const createdAt = new Date();
    await run(
      this.dialect,
      this.db.insert(guardrailEvents).values({
        id,
        agentRunId: input.agentRunId,
        cardId: input.cardId,
        kind: input.kind,
        decision: input.decision,
        subject: input.subject,
        detail: input.detail,
        createdAt,
      }),
    );
    return {
      id,
      agentRunId: input.agentRunId,
      cardId: input.cardId,
      kind: input.kind,
      decision: input.decision,
      subject: input.subject,
      detail: input.detail,
      createdAt: createdAt.toISOString(),
    };
  }

  async listGuardrailEvents(cardId: string): Promise<GuardrailEvent[]> {
    const { guardrailEvents } = this.t();
    const rows = await many<typeof guardrailEvents.$inferSelect>(
      this.dialect,
      this.db.select().from(guardrailEvents).where(eq(guardrailEvents.cardId, cardId)).orderBy(asc(guardrailEvents.createdAt)),
    );
    return rows.map((row) => this.toEvent(row));
  }

  async listProviders(): Promise<Array<ProviderConfig & { encryptedSecret: string | null }>> {
    const { providerConfigs } = this.t();
    const rows = await many<typeof providerConfigs.$inferSelect>(
      this.dialect,
      this.db.select().from(providerConfigs).orderBy(asc(providerConfigs.kind)),
    );
    return rows.map((row) => ({ ...this.toProvider(row, null), encryptedSecret: row.encryptedSecret }));
  }

  async getProviderByKind(kind: string): Promise<(ProviderConfig & { encryptedSecret: string | null }) | null> {
    const { providerConfigs } = this.t();
    const row = await one<typeof providerConfigs.$inferSelect>(
      this.dialect,
      this.db.select().from(providerConfigs).where(eq(providerConfigs.kind, kind)),
    );
    if (!row) return null;
    return { ...this.toProvider(row, null), encryptedSecret: row.encryptedSecret };
  }

  async upsertProvider(input: UpsertProviderInput & { encryptedSecret?: string | null; secretPreview?: string | null }): Promise<ProviderConfig> {
    const existing = await this.getProviderByKind(input.kind);
    const now = new Date();
    const { providerConfigs } = this.t();
    if (!existing) {
      const id = createId("prv");
      await run(
        this.dialect,
        this.db.insert(providerConfigs).values({
          id,
          kind: input.kind,
          label: input.label ?? defaultProviderLabel(input.kind),
          enabled: input.enabled ?? true,
          encryptedSecret: input.encryptedSecret ?? null,
          baseUrl: input.baseUrl ?? null,
          model: input.model ?? null,
          createdAt: now,
          updatedAt: now,
        }),
      );
    } else {
      await run(
        this.dialect,
        this.db
          .update(providerConfigs)
          .set({
            label: input.label ?? existing.label,
            enabled: input.enabled ?? existing.enabled,
            encryptedSecret: input.encryptedSecret === undefined ? existing.encryptedSecret : input.encryptedSecret,
            baseUrl: input.baseUrl === undefined ? existing.baseUrl : input.baseUrl,
            model: input.model === undefined ? existing.model : input.model,
            updatedAt: now,
          })
          .where(eq(providerConfigs.kind, input.kind)),
      );
    }
    const saved = await this.getProviderByKind(input.kind);
    if (!saved) throw new Error("Provider upsert failed");
    return this.toProvider(
      {
        id: saved.id,
        kind: saved.kind,
        label: saved.label,
        enabled: saved.enabled,
        encryptedSecret: saved.encryptedSecret,
        baseUrl: saved.baseUrl,
        model: saved.model,
        createdAt: new Date(saved.createdAt),
        updatedAt: new Date(saved.updatedAt),
      },
      input.secretPreview ?? null,
    );
  }

  async listAgents(): Promise<AgentProfile[]> {
    const { agents } = this.t();
    const rows = await many<typeof agents.$inferSelect>(this.dialect, this.db.select().from(agents).orderBy(asc(agents.createdAt)));
    const profiles: AgentProfile[] = [];
    for (const row of rows) profiles.push(await this.toAgent(row));
    return profiles;
  }

  async getAgent(id: string): Promise<AgentProfile | null> {
    const { agents } = this.t();
    const row = await one<typeof agents.$inferSelect>(this.dialect, this.db.select().from(agents).where(eq(agents.id, id)));
    return row ? this.toAgent(row) : null;
  }

  async getAgentByHandle(handle: string): Promise<AgentProfile | null> {
    const { agents } = this.t();
    const row = await one<typeof agents.$inferSelect>(
      this.dialect,
      this.db.select().from(agents).where(eq(agents.handle, normalizeHandle(handle))),
    );
    return row ? this.toAgent(row) : null;
  }

  async createAgent(input: CreateAgentInput): Promise<AgentProfile> {
    const { agents } = this.t();
    const now = new Date();
    const id = createId("agt");
    try {
      await run(
        this.dialect,
        this.db.insert(agents).values({
          id,
          name: input.name,
          handle: normalizeHandle(input.handle),
          provider: input.provider,
          model: input.model ?? null,
          instructions: input.instructions ?? "",
          createdAt: now,
          updatedAt: now,
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new StoreError(409, "conflict", "An agent with that handle already exists.");
      throw error;
    }
    const agent = await this.getAgent(id);
    if (!agent) throw new Error("Agent insert failed");
    return agent;
  }

  async updateAgent(id: string, patch: UpdateAgentInput): Promise<AgentProfile> {
    const existing = await this.getAgent(id);
    if (!existing) throw new StoreError(404, "not_found", "Agent not found.");
    const { agents } = this.t();
    try {
      await run(
        this.dialect,
        this.db
          .update(agents)
          .set({
            name: patch.name ?? existing.name,
            handle: patch.handle ? normalizeHandle(patch.handle) : existing.handle,
            provider: patch.provider ?? existing.provider,
            model: patch.model === undefined ? existing.model : patch.model,
            instructions: patch.instructions ?? existing.instructions,
            updatedAt: new Date(),
          })
          .where(eq(agents.id, id)),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new StoreError(409, "conflict", "An agent with that handle already exists.");
      throw error;
    }
    const agent = await this.getAgent(id);
    if (!agent) throw new Error("Agent update failed");
    return agent;
  }

  async deleteAgent(id: string): Promise<void> {
    const existing = await this.getAgent(id);
    if (!existing) throw new StoreError(404, "not_found", "Agent not found.");
    const { agents, agentEnvVars, agentMemories } = this.t();
    await run(this.dialect, this.db.delete(agentEnvVars).where(eq(agentEnvVars.agentId, id)));
    await run(this.dialect, this.db.delete(agentMemories).where(eq(agentMemories.agentId, id)));
    await run(this.dialect, this.db.delete(agents).where(eq(agents.id, id)));
  }

  async listEnvVars(agentId: string): Promise<Array<AgentEnvVar & { encryptedValue: string }>> {
    const { agentEnvVars } = this.t();
    const rows = await many<typeof agentEnvVars.$inferSelect>(
      this.dialect,
      this.db.select().from(agentEnvVars).where(eq(agentEnvVars.agentId, agentId)).orderBy(asc(agentEnvVars.key)),
    );
    return rows.map((row) => ({
      id: row.id,
      agentId: row.agentId,
      key: row.key,
      valuePreview: "********",
      encryptedValue: row.encryptedValue,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    }));
  }

  async upsertEnvVar(agentId: string, key: string, encryptedValue: string, preview: string): Promise<AgentEnvVar> {
    if (!(await this.getAgent(agentId))) throw new StoreError(404, "not_found", "Agent not found.");
    const { agentEnvVars } = this.t();
    const existing = await one<typeof agentEnvVars.$inferSelect>(
      this.dialect,
      this.db.select().from(agentEnvVars).where(and(eq(agentEnvVars.agentId, agentId), eq(agentEnvVars.key, key))),
    );
    const now = new Date();
    if (existing) {
      await run(
        this.dialect,
        this.db.update(agentEnvVars).set({ encryptedValue, updatedAt: now }).where(eq(agentEnvVars.id, existing.id)),
      );
      return {
        id: existing.id,
        agentId,
        key,
        valuePreview: preview,
        createdAt: iso(existing.createdAt),
        updatedAt: now.toISOString(),
      };
    }
    const id = createId("env");
    await run(
      this.dialect,
      this.db.insert(agentEnvVars).values({
        id,
        agentId,
        key,
        encryptedValue,
        createdAt: now,
        updatedAt: now,
      }),
    );
    return { id, agentId, key, valuePreview: preview, createdAt: now.toISOString(), updatedAt: now.toISOString() };
  }

  async deleteEnvVar(agentId: string, key: string): Promise<void> {
    const { agentEnvVars } = this.t();
    await run(this.dialect, this.db.delete(agentEnvVars).where(and(eq(agentEnvVars.agentId, agentId), eq(agentEnvVars.key, key))));
  }

  async insertMemory(input: CreateMemoryInput & { agentId: string | null; embedding: number[] }): Promise<AgentMemory> {
    const { agentMemories } = this.t();
    const now = new Date();
    const id = createId("mem");
    await run(
      this.dialect,
      this.db.insert(agentMemories).values({
        id,
        agentId: input.agentId,
        projectId: input.projectId ?? null,
        scope: input.scope ?? (input.agentId ? "agent" : "project"),
        text: input.text,
        tags: this.jsonValue(input.tags ?? []),
        metadata: this.jsonValue(input.metadata ?? {}),
        sourceRoomId: input.sourceRoomId ?? null,
        sourceCardId: input.sourceCardId ?? null,
        embedding: JSON.stringify(input.embedding),
        createdAt: now,
        updatedAt: now,
      }),
    );
    const memory = await this.getMemory(id);
    if (!memory) throw new Error("Memory insert failed");
    return memory;
  }

  async getMemory(id: string): Promise<AgentMemory | null> {
    const { agentMemories } = this.t();
    const row = await one<typeof agentMemories.$inferSelect>(this.dialect, this.db.select().from(agentMemories).where(eq(agentMemories.id, id)));
    return row ? this.toMemory(row) : null;
  }

  async getMemoryEmbedding(id: string): Promise<number[] | null> {
    const { agentMemories } = this.t();
    const row = await one<typeof agentMemories.$inferSelect>(this.dialect, this.db.select().from(agentMemories).where(eq(agentMemories.id, id)));
    if (!row?.embedding) return null;
    return asJson<number[]>(row.embedding, []);
  }

  async listMemories(filter: { agentId?: string | null; projectId?: string | null }): Promise<AgentMemory[]> {
    const { agentMemories } = this.t();
    const rows = await many<typeof agentMemories.$inferSelect>(
      this.dialect,
      this.db.select().from(agentMemories).orderBy(asc(agentMemories.createdAt)),
    );
    return rows
      .filter((row) => {
        if (filter.agentId && row.agentId !== filter.agentId && row.scope !== "project") return false;
        if (filter.agentId && row.scope === "agent" && row.agentId !== filter.agentId) return false;
        if (filter.projectId && row.projectId && row.projectId !== filter.projectId) return false;
        if (filter.agentId && !filter.projectId) {
          return row.agentId === filter.agentId || row.scope === "project";
        }
        return true;
      })
      .map((row) => this.toMemory(row));
  }

  async listMemoryRows(): Promise<Array<AgentMemory & { embedding: number[] }>> {
    const { agentMemories } = this.t();
    const rows = await many<typeof agentMemories.$inferSelect>(this.dialect, this.db.select().from(agentMemories));
    return rows.map((row) => ({ ...this.toMemory(row), embedding: asJson<number[]>(row.embedding, []) }));
  }

  async deleteMemory(id: string): Promise<void> {
    const existing = await this.getMemory(id);
    if (!existing) throw new StoreError(404, "not_found", "Memory not found.");
    const { agentMemories } = this.t();
    await run(this.dialect, this.db.delete(agentMemories).where(eq(agentMemories.id, id)));
  }

  async listReviewComments(cardId: string): Promise<ReviewComment[]> {
    const { reviewComments } = this.t();
    const rows = await many<typeof reviewComments.$inferSelect>(
      this.dialect,
      this.db.select().from(reviewComments).where(eq(reviewComments.cardId, cardId)).orderBy(asc(reviewComments.createdAt)),
    );
    return rows.map((row) => this.toComment(row));
  }

  async addReviewComment(
    input: CreateReviewCommentInput & {
      cardId: string;
      roomId: string;
      authorName: string;
      authorId?: string | null;
      messageId: string | null;
      externalId?: string | null;
    },
  ): Promise<ReviewComment> {
    const { reviewComments } = this.t();
    const id = createId("cmt");
    const createdAt = new Date();
    await run(
      this.dialect,
      this.db.insert(reviewComments).values({
        id,
        cardId: input.cardId,
        roomId: input.roomId,
        filePath: input.filePath,
        line: input.line,
        side: input.side ?? "new",
        body: input.body,
        authorName: input.authorName,
        authorId: input.authorId ?? null,
        messageId: input.messageId,
        externalId: input.externalId ?? null,
        createdAt,
      }),
    );
    return {
      id,
      cardId: input.cardId,
      roomId: input.roomId,
      filePath: input.filePath,
      line: input.line,
      side: input.side ?? "new",
      body: input.body,
      authorName: input.authorName,
      authorId: input.authorId ?? null,
      messageId: input.messageId,
      externalId: input.externalId ?? null,
      createdAt: createdAt.toISOString(),
    };
  }

  async findReviewCommentByExternalId(cardId: string, externalId: string): Promise<ReviewComment | null> {
    const { reviewComments } = this.t();
    const row = await one<typeof reviewComments.$inferSelect>(
      this.dialect,
      this.db.select().from(reviewComments).where(and(eq(reviewComments.cardId, cardId), eq(reviewComments.externalId, externalId))),
    );
    return row ? this.toComment(row) : null;
  }

  async findCardByExternalKey(projectId: string, externalKey: string): Promise<Card | null> {
    const { cards } = this.t();
    const row = await one<typeof cards.$inferSelect>(
      this.dialect,
      this.db.select().from(cards).where(and(eq(cards.projectId, projectId), eq(cards.externalKey, externalKey))),
    );
    return row ? this.toCard(row) : null;
  }

  async getSettings(): Promise<AppSettings> {
    const { appSettings } = this.t();
    const rows = await many<typeof appSettings.$inferSelect>(this.dialect, this.db.select().from(appSettings));
    const map = new Map(rows.map((row) => [row.key, row.value]));
    return {
      controlPlaneUrl: map.get("controlPlaneUrl") ?? "http://127.0.0.1:8787",
      embeddingProvider: (map.get("embeddingProvider") as AppSettings["embeddingProvider"]) ?? "hash",
      embeddingModel: map.get("embeddingModel") ?? null,
      ollamaBaseUrl: map.get("ollamaBaseUrl") ?? null,
      secretWarning: null,
    };
  }

  async updateSettings(patch: UpdateSettingsInput): Promise<AppSettings> {
    const current = await this.getSettings();
    const next = { ...current, ...patch };
    await this.setSetting("controlPlaneUrl", next.controlPlaneUrl);
    await this.setSetting("embeddingProvider", next.embeddingProvider);
    if (next.embeddingModel) await this.setSetting("embeddingModel", next.embeddingModel);
    if (next.ollamaBaseUrl) await this.setSetting("ollamaBaseUrl", next.ollamaBaseUrl);
    return this.getSettings();
  }

  private async setSetting(key: string, value: string): Promise<void> {
    const { appSettings } = this.t();
    const existing = await one<typeof appSettings.$inferSelect>(this.dialect, this.db.select().from(appSettings).where(eq(appSettings.key, key)));
    const now = new Date();
    if (existing) {
      await run(this.dialect, this.db.update(appSettings).set({ value, updatedAt: now }).where(eq(appSettings.key, key)));
      return;
    }
    await run(this.dialect, this.db.insert(appSettings).values({ key, value, updatedAt: now }));
  }

  async listUsers(): Promise<UserAccount[]> {
    const { users } = this.t();
    const rows = await many<typeof users.$inferSelect>(this.dialect, this.db.select().from(users).orderBy(asc(users.createdAt)));
    return rows.map((row) => this.toUser(row));
  }

  async getUser(id: string): Promise<UserAccount | null> {
    const { users } = this.t();
    const row = await one<typeof users.$inferSelect>(this.dialect, this.db.select().from(users).where(eq(users.id, id)));
    return row ? this.toUser(row) : null;
  }

  async getUserByEmail(email: string): Promise<(UserAccount & { passwordHash: string; passwordSalt: string }) | null> {
    const { users } = this.t();
    const row = await one<typeof users.$inferSelect>(
      this.dialect,
      this.db.select().from(users).where(eq(users.email, email.trim().toLowerCase())),
    );
    return row ? { ...this.toUser(row), passwordHash: row.passwordHash, passwordSalt: row.passwordSalt } : null;
  }

  async getUserByHandle(handle: string): Promise<UserAccount | null> {
    const { users } = this.t();
    const row = await one<typeof users.$inferSelect>(
      this.dialect,
      this.db.select().from(users).where(eq(users.handle, handle.trim().toLowerCase())),
    );
    return row ? this.toUser(row) : null;
  }

  async createUser(input: {
    id?: string;
    email: string;
    handle: string;
    displayName: string;
    passwordHash: string;
    passwordSalt: string;
    role?: UserRole;
  }): Promise<UserAccount> {
    const { users } = this.t();
    const now = new Date();
    const id = input.id ?? createId("usr");
    try {
      await run(
        this.dialect,
        this.db.insert(users).values({
          id,
          email: input.email.trim().toLowerCase(),
          handle: input.handle.trim().toLowerCase(),
          displayName: input.displayName,
          passwordHash: input.passwordHash,
          passwordSalt: input.passwordSalt,
          role: input.role ?? "member",
          createdAt: now,
          updatedAt: now,
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new StoreError(409, "conflict", "An account with that email or handle already exists.");
      throw error;
    }
    const user = await this.getUser(id);
    if (!user) throw new Error("User insert failed");
    return user;
  }

  async createSession(input: { userId: string; tokenHash: string; kind: "cookie" | "bearer"; expiresAt: Date }): Promise<string> {
    const { sessions } = this.t();
    const id = createId("ses");
    await run(
      this.dialect,
      this.db.insert(sessions).values({
        id,
        userId: input.userId,
        tokenHash: input.tokenHash,
        kind: input.kind,
        expiresAt: input.expiresAt,
        createdAt: new Date(),
      }),
    );
    return id;
  }

  async getSessionByTokenHash(tokenHash: string): Promise<{ id: string; userId: string; expiresAt: Date } | null> {
    const { sessions } = this.t();
    const row = await one<typeof sessions.$inferSelect>(
      this.dialect,
      this.db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)),
    );
    if (!row) return null;
    return { id: row.id, userId: row.userId, expiresAt: row.expiresAt instanceof Date ? row.expiresAt : new Date(row.expiresAt) };
  }

  async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    const { sessions } = this.t();
    await run(this.dialect, this.db.delete(sessions).where(eq(sessions.tokenHash, tokenHash)));
  }

  async addProjectMember(projectId: string, userId: string, role: UserRole = "member"): Promise<void> {
    const existing = await this.getProjectMember(projectId, userId);
    if (existing) return;
    const { projectMembers } = this.t();
    await run(
      this.dialect,
      this.db.insert(projectMembers).values({
        id: createId("pmm"),
        projectId,
        userId,
        role,
        createdAt: new Date(),
      }),
    );
  }

  async getProjectMember(projectId: string, userId: string): Promise<{ role: UserRole } | null> {
    const { projectMembers } = this.t();
    const row = await one<typeof projectMembers.$inferSelect>(
      this.dialect,
      this.db.select().from(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId))),
    );
    if (!row) return null;
    return { role: row.role === "owner" ? "owner" : "member" };
  }

  async listProjectMembers(projectId: string): Promise<Array<{ userId: string; role: UserRole }>> {
    const { projectMembers } = this.t();
    const rows = await many<typeof projectMembers.$inferSelect>(
      this.dialect,
      this.db.select().from(projectMembers).where(eq(projectMembers.projectId, projectId)),
    );
    return rows.map((row) => ({ userId: row.userId, role: row.role === "owner" ? "owner" : "member" }));
  }

  async getGitIntegration(projectId: string): Promise<(ProjectGitIntegration & { encryptedToken: string | null }) | null> {
    const { projectGitIntegrations } = this.t();
    const row = await one<typeof projectGitIntegrations.$inferSelect>(
      this.dialect,
      this.db.select().from(projectGitIntegrations).where(eq(projectGitIntegrations.projectId, projectId)),
    );
    return row ? { ...this.toGitIntegration(row, null), encryptedToken: row.encryptedToken } : null;
  }

  async upsertGitIntegration(
    projectId: string,
    input: UpsertGitIntegrationInput & { encryptedToken?: string | null; tokenPreview?: string | null },
  ): Promise<ProjectGitIntegration> {
    if (!(await this.getProject(projectId))) throw new StoreError(404, "not_found", "Project not found.");
    const existing = await this.getGitIntegration(projectId);
    const now = new Date();
    const { projectGitIntegrations } = this.t();
    if (!existing) {
      await run(
        this.dialect,
        this.db.insert(projectGitIntegrations).values({
          projectId,
          provider: input.provider,
          baseUrl: input.baseUrl ?? null,
          owner: input.owner,
          repo: input.repo,
          defaultBaseBranch: input.defaultBaseBranch ?? "main",
          username: input.username ?? null,
          encryptedToken: input.encryptedToken ?? null,
          createdAt: now,
          updatedAt: now,
        }),
      );
    } else {
      await run(
        this.dialect,
        this.db
          .update(projectGitIntegrations)
          .set({
            provider: input.provider,
            baseUrl: input.baseUrl === undefined ? existing.baseUrl : input.baseUrl,
            owner: input.owner,
            repo: input.repo,
            defaultBaseBranch: input.defaultBaseBranch ?? existing.defaultBaseBranch,
            username: input.username === undefined ? existing.username : input.username,
            encryptedToken: input.encryptedToken === undefined ? existing.encryptedToken : input.encryptedToken,
            updatedAt: now,
          })
          .where(eq(projectGitIntegrations.projectId, projectId)),
      );
    }
    const saved = await this.getGitIntegration(projectId);
    if (!saved) throw new Error("Git integration upsert failed");
    return this.toGitIntegration(
      {
        projectId: saved.projectId,
        provider: saved.provider,
        baseUrl: saved.baseUrl,
        owner: saved.owner,
        repo: saved.repo,
        defaultBaseBranch: saved.defaultBaseBranch,
        username: saved.username,
        encryptedToken: saved.encryptedToken,
        createdAt: new Date(saved.createdAt),
        updatedAt: new Date(saved.updatedAt),
      },
      input.tokenPreview ?? saved.tokenPreview,
    );
  }

  async getJiraConfig(projectId: string): Promise<(ProjectJiraConfig & { encryptedToken: string | null }) | null> {
    const { projectJiraConfigs } = this.t();
    const row = await one<typeof projectJiraConfigs.$inferSelect>(
      this.dialect,
      this.db.select().from(projectJiraConfigs).where(eq(projectJiraConfigs.projectId, projectId)),
    );
    return row ? { ...this.toJiraConfig(row, null), encryptedToken: row.encryptedToken } : null;
  }

  async listEnabledJiraConfigs(): Promise<Array<ProjectJiraConfig & { encryptedToken: string | null }>> {
    const { projectJiraConfigs } = this.t();
    const rows = await many<typeof projectJiraConfigs.$inferSelect>(this.dialect, this.db.select().from(projectJiraConfigs));
    return rows.filter((row) => Boolean(row.enabled)).map((row) => ({ ...this.toJiraConfig(row, null), encryptedToken: row.encryptedToken }));
  }

  async upsertJiraConfig(
    projectId: string,
    input: UpsertJiraConfigInput & { encryptedToken?: string | null; tokenPreview?: string | null },
  ): Promise<ProjectJiraConfig> {
    if (!(await this.getProject(projectId))) throw new StoreError(404, "not_found", "Project not found.");
    const existing = await this.getJiraConfig(projectId);
    const now = new Date();
    const { projectJiraConfigs } = this.t();
    const mapping = input.statusMapping ?? existing?.statusMapping ?? {};
    if (!existing) {
      await run(
        this.dialect,
        this.db.insert(projectJiraConfigs).values({
          projectId,
          enabled: input.enabled ?? false,
          baseUrl: input.baseUrl ?? "",
          authMode: input.authMode ?? "basic",
          email: input.email ?? null,
          encryptedToken: input.encryptedToken ?? null,
          projectKey: input.projectKey ?? "",
          jqlFilter: input.jqlFilter ?? null,
          syncDirection: input.syncDirection ?? "bidirectional",
          statusMapping: this.jsonValue(mapping),
          syncIntervalSeconds: input.syncIntervalSeconds ?? 0,
          lastSyncedAt: null,
          createdAt: now,
          updatedAt: now,
        }),
      );
    } else {
      await run(
        this.dialect,
        this.db
          .update(projectJiraConfigs)
          .set({
            enabled: input.enabled ?? existing.enabled,
            baseUrl: input.baseUrl ?? existing.baseUrl,
            authMode: input.authMode ?? existing.authMode,
            email: input.email === undefined ? existing.email : input.email,
            encryptedToken: input.encryptedToken === undefined ? existing.encryptedToken : input.encryptedToken,
            projectKey: input.projectKey ?? existing.projectKey,
            jqlFilter: input.jqlFilter === undefined ? existing.jqlFilter : input.jqlFilter,
            syncDirection: input.syncDirection ?? existing.syncDirection,
            statusMapping: this.jsonValue(mapping),
            syncIntervalSeconds: input.syncIntervalSeconds ?? existing.syncIntervalSeconds,
            updatedAt: now,
          })
          .where(eq(projectJiraConfigs.projectId, projectId)),
      );
    }
    const saved = await this.getJiraConfig(projectId);
    if (!saved) throw new Error("Jira config upsert failed");
    return this.toJiraConfig(
      {
        projectId: saved.projectId,
        enabled: saved.enabled,
        baseUrl: saved.baseUrl,
        authMode: saved.authMode,
        email: saved.email,
        encryptedToken: saved.encryptedToken,
        projectKey: saved.projectKey,
        jqlFilter: saved.jqlFilter,
        syncDirection: saved.syncDirection,
        statusMapping: saved.statusMapping,
        syncIntervalSeconds: saved.syncIntervalSeconds,
        lastSyncedAt: saved.lastSyncedAt ? new Date(saved.lastSyncedAt) : null,
        createdAt: new Date(saved.createdAt),
        updatedAt: new Date(saved.updatedAt),
      },
      input.tokenPreview ?? saved.tokenPreview,
    );
  }

  async markJiraSynced(projectId: string): Promise<void> {
    const { projectJiraConfigs } = this.t();
    await run(
      this.dialect,
      this.db.update(projectJiraConfigs).set({ lastSyncedAt: new Date(), updatedAt: new Date() }).where(eq(projectJiraConfigs.projectId, projectId)),
    );
  }

  async createApproval(input: {
    projectId: string;
    cardId: string;
    roomId: string;
    agentRunId?: string | null;
    action?: string;
    requestedBy?: string | null;
    detail?: string;
  }): Promise<ApprovalRequest> {
    const pending = await this.getPendingApproval(input.cardId);
    if (pending) return pending;
    const { approvalRequests } = this.t();
    const now = new Date();
    const id = createId("apr");
    await run(
      this.dialect,
      this.db.insert(approvalRequests).values({
        id,
        projectId: input.projectId,
        cardId: input.cardId,
        roomId: input.roomId,
        agentRunId: input.agentRunId ?? null,
        action: input.action ?? "push_and_pr",
        status: "pending",
        requestedBy: input.requestedBy ?? null,
        decidedBy: null,
        decidedAt: null,
        detail: input.detail ?? "Push and pull request are waiting for a person.",
        createdAt: now,
        updatedAt: now,
      }),
    );
    const created = await this.getApproval(id);
    if (!created) throw new Error("Approval insert failed");
    return created;
  }

  async getApproval(id: string): Promise<ApprovalRequest | null> {
    const { approvalRequests } = this.t();
    const row = await one<typeof approvalRequests.$inferSelect>(
      this.dialect,
      this.db.select().from(approvalRequests).where(eq(approvalRequests.id, id)),
    );
    return row ? this.toApproval(row) : null;
  }

  async getPendingApproval(cardId: string): Promise<ApprovalRequest | null> {
    const { approvalRequests } = this.t();
    const rows = await many<typeof approvalRequests.$inferSelect>(
      this.dialect,
      this.db.select().from(approvalRequests).where(eq(approvalRequests.cardId, cardId)).orderBy(asc(approvalRequests.createdAt)),
    );
    const pending = [...rows].reverse().find((row) => row.status === "pending");
    return pending ? this.toApproval(pending) : null;
  }

  async getLatestApproval(cardId: string): Promise<ApprovalRequest | null> {
    const { approvalRequests } = this.t();
    const rows = await many<typeof approvalRequests.$inferSelect>(
      this.dialect,
      this.db.select().from(approvalRequests).where(eq(approvalRequests.cardId, cardId)).orderBy(asc(approvalRequests.createdAt)),
    );
    const latest = rows[rows.length - 1];
    return latest ? this.toApproval(latest) : null;
  }

  async decideApproval(id: string, status: ApprovalStatus, decidedBy: string, detail?: string): Promise<ApprovalRequest> {
    const existing = await this.getApproval(id);
    if (!existing) throw new StoreError(404, "not_found", "Approval request not found.");
    if (existing.status !== "pending") throw new StoreError(409, "conflict", "This approval request is already decided.");
    const { approvalRequests } = this.t();
    await run(
      this.dialect,
      this.db
        .update(approvalRequests)
        .set({
          status,
          decidedBy,
          decidedAt: new Date(),
          detail: detail ?? existing.detail,
          updatedAt: new Date(),
        })
        .where(eq(approvalRequests.id, id)),
    );
    const updated = await this.getApproval(id);
    if (!updated) throw new Error("Approval update failed");
    return updated;
  }

  private jsonValue(value: unknown): never {
    if (this.dialect === "sqlite") return JSON.stringify(value) as never;
    return value as never;
  }

  private async transaction(fn: (tx: any) => Promise<void>): Promise<void> {
    if (this.handle.dialect === "sqlite") {
      await fn(this.handle.db);
      return;
    }
    await this.handle.db.transaction(async (tx) => {
      await fn(tx);
    });
  }

  private toProject(row: Tables["projects"]["$inferSelect"]): Project {
    return {
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      slug: row.slug,
      description: row.description,
      repoRoot: row.repoRoot,
      gitProvider: asGitProvider(row.gitProvider),
      gitRemote: row.gitRemote,
      issueTracker: asTracker(row.issueTracker),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toCard(row: Tables["cards"]["$inferSelect"]): Card {
    if (!row.roomId) throw new Error(`Card ${row.id} is missing a room`);
    return {
      id: row.id,
      projectId: row.projectId,
      roomId: row.roomId,
      title: row.title,
      body: row.body,
      status: asStatus(row.status),
      externalKey: row.externalKey,
      branchName: row.branchName,
      worktreePath: row.worktreePath,
      pullRequestUrl: row.pullRequestUrl,
      pullRequestNumber: row.pullRequestNumber,
      pullRequestStatus: row.pullRequestStatus ?? null,
      externalTracker: row.externalTracker === "jira" || row.externalTracker === "native" ? row.externalTracker : null,
      externalUrl: row.externalUrl ?? null,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toRoom(row: Tables["rooms"]["$inferSelect"]): Room {
    return {
      id: row.id,
      projectId: row.projectId,
      kind: asKind(row.kind),
      title: row.title,
      cardId: row.cardId,
      participantIds: asJson<string[]>(row.participantIds, []),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toMessage(row: Tables["messages"]["$inferSelect"]): Message {
    const authorType = row.authorType === "agent" || row.authorType === "system" ? row.authorType : "human";
    return {
      id: row.id,
      roomId: row.roomId,
      authorType,
      authorId: row.authorId,
      authorName: row.authorName,
      body: row.body,
      mentions: asJson<MentionRef[]>(row.mentions, []),
      agentRunId: row.agentRunId,
      createdAt: iso(row.createdAt),
    };
  }

  private toRun(row: Tables["agentRuns"]["$inferSelect"]): AgentRun {
    return {
      id: row.id,
      roomId: row.roomId,
      cardId: row.cardId,
      adapterId: row.adapterId,
      status: asRunStatus(row.status),
      prompt: row.prompt,
      output: row.output,
      stepCount: row.stepCount,
      tokenCount: row.tokenCount,
      startedAt: isoOrNull(row.startedAt),
      finishedAt: isoOrNull(row.finishedAt),
      createdAt: iso(row.createdAt),
    };
  }

  private toEvent(row: Tables["guardrailEvents"]["$inferSelect"]): GuardrailEvent {
    const decision = row.decision === "allow" || row.decision === "deny" || row.decision === "hold" ? row.decision : "hold";
    return {
      id: row.id,
      agentRunId: row.agentRunId,
      cardId: row.cardId,
      kind: row.kind,
      decision,
      subject: row.subject,
      detail: row.detail,
      createdAt: iso(row.createdAt),
    };
  }

  private toProvider(
    row: {
      id: string;
      kind: string;
      label: string;
      enabled: boolean | number;
      encryptedSecret: string | null;
      baseUrl: string | null;
      model: string | null;
      createdAt: Date;
      updatedAt: Date;
    },
    preview: string | null,
  ): ProviderConfig {
    const hasSecret = Boolean(row.encryptedSecret);
    return {
      id: row.id,
      kind: asProviderKind(row.kind),
      label: row.label,
      enabled: Boolean(row.enabled),
      baseUrl: row.baseUrl,
      model: row.model,
      secretPreview: preview ?? (hasSecret ? "********" : null),
      hasSecret,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private async toAgent(row: Tables["agents"]["$inferSelect"]): Promise<AgentProfile> {
    const envVars = await this.listEnvVars(row.id);
    return {
      id: row.id,
      name: row.name,
      handle: row.handle,
      provider: row.provider,
      model: row.model,
      instructions: row.instructions,
      envVars: envVars.map(({ encryptedValue: _encrypted, ...rest }) => rest),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toMemory(row: Tables["agentMemories"]["$inferSelect"]): AgentMemory {
    return {
      id: row.id,
      agentId: row.agentId,
      projectId: row.projectId,
      scope: asScope(row.scope),
      text: row.text,
      tags: asJson<string[]>(row.tags, []),
      metadata: asJson<Record<string, unknown>>(row.metadata, {}),
      sourceRoomId: row.sourceRoomId,
      sourceCardId: row.sourceCardId,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toComment(row: Tables["reviewComments"]["$inferSelect"]): ReviewComment {
    return {
      id: row.id,
      cardId: row.cardId,
      roomId: row.roomId,
      filePath: row.filePath,
      line: row.line,
      side: row.side === "old" ? "old" : "new",
      body: row.body,
      authorName: row.authorName,
      authorId: row.authorId ?? null,
      messageId: row.messageId,
      externalId: row.externalId ?? null,
      createdAt: iso(row.createdAt),
    };
  }

  private toUser(row: Tables["users"]["$inferSelect"]): UserAccount {
    return {
      id: row.id,
      email: row.email,
      handle: row.handle,
      displayName: row.displayName,
      role: row.role === "owner" ? "owner" : "member",
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toGitIntegration(
    row: {
      projectId: string;
      provider: string;
      baseUrl: string | null;
      owner: string;
      repo: string;
      defaultBaseBranch: string;
      username: string | null;
      encryptedToken: string | null;
      createdAt: Date;
      updatedAt: Date;
    },
    preview: string | null,
  ): ProjectGitIntegration {
    const hasToken = Boolean(row.encryptedToken);
    return {
      projectId: row.projectId,
      provider: asGitProvider(row.provider) ?? "github",
      baseUrl: row.baseUrl,
      owner: row.owner,
      repo: row.repo,
      defaultBaseBranch: row.defaultBaseBranch,
      username: row.username,
      hasToken,
      tokenPreview: preview ?? (hasToken ? "********" : null),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toJiraConfig(
    row: {
      projectId: string;
      enabled: boolean | number;
      baseUrl: string;
      authMode: string;
      email: string | null;
      encryptedToken: string | null;
      projectKey: string;
      jqlFilter: string | null;
      syncDirection: string;
      statusMapping: unknown;
      syncIntervalSeconds: number;
      lastSyncedAt: Date | string | number | null;
      createdAt: Date;
      updatedAt: Date;
    },
    preview: string | null,
  ): ProjectJiraConfig {
    const hasToken = Boolean(row.encryptedToken);
    const direction: GitSyncDirection =
      row.syncDirection === "pull" || row.syncDirection === "push" || row.syncDirection === "bidirectional"
        ? row.syncDirection
        : "bidirectional";
    const authMode: JiraAuthMode = row.authMode === "bearer" ? "bearer" : "basic";
    return {
      projectId: row.projectId,
      enabled: Boolean(row.enabled),
      baseUrl: row.baseUrl,
      authMode,
      email: row.email,
      hasToken,
      tokenPreview: preview ?? (hasToken ? "********" : null),
      projectKey: row.projectKey,
      jqlFilter: row.jqlFilter,
      syncDirection: direction,
      statusMapping: asJson<Record<string, string>>(row.statusMapping, {}),
      syncIntervalSeconds: row.syncIntervalSeconds,
      lastSyncedAt: isoOrNull(row.lastSyncedAt),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toApproval(row: Tables["approvalRequests"]["$inferSelect"]): ApprovalRequest {
    const status: ApprovalStatus = row.status === "approved" || row.status === "rejected" ? row.status : "pending";
    return {
      id: row.id,
      projectId: row.projectId,
      cardId: row.cardId,
      roomId: row.roomId,
      agentRunId: row.agentRunId,
      action: row.action,
      status,
      requestedBy: row.requestedBy,
      decidedBy: row.decidedBy,
      decidedAt: isoOrNull(row.decidedAt),
      detail: row.detail,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }
}

function defaultProviderLabel(kind: string): string {
  if (kind === "cli-claude") return "Claude Code CLI";
  if (kind === "cli-codex") return "Codex CLI";
  if (kind === "cli-opencode") return "OpenCode CLI";
  if (kind === "api-anthropic") return "Anthropic API";
  if (kind === "api-openai") return "OpenAI API";
  if (kind === "api-openrouter") return "OpenRouter";
  return kind;
}
