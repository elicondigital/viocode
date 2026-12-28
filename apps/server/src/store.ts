import {
  agentRuns,
  cards,
  guardrailEvents,
  messages,
  projects,
  rooms,
  type ViocodeDatabase,
} from "@viocode/db";
import {
  CARD_STATUSES,
  CARD_STATUS_LABELS,
  createId,
  planWorktree,
  slugify,
  type AgentRun,
  type AgentRunStatus,
  type Board,
  type Card,
  type CardStatus,
  type CreateCardInput,
  type CreateProjectInput,
  type CreateRoomInput,
  type GitProviderId,
  type GuardrailEvent,
  type IssueTrackerId,
  type MentionRef,
  type Message,
  type Project,
  type PromoteRoomInput,
  type Room,
  type RoomKind,
  type UpdateCardInput,
} from "@viocode/core";
import { and, asc, eq } from "drizzle-orm";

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

function iso(value: Date): string {
  return value.toISOString();
}

function isoOrNull(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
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

export class Store {
  constructor(private readonly db: ViocodeDatabase) {}

  listProjects(): Project[] {
    return this.db.select().from(projects).orderBy(asc(projects.createdAt)).all().map((row) => this.toProject(row));
  }

  getProject(id: string): Project | null {
    const row = this.db.select().from(projects).where(eq(projects.id, id)).get();
    return row ? this.toProject(row) : null;
  }

  createProject(input: CreateProjectInput): Project {
    const now = new Date();
    const id = createId("prj");
    try {
      this.db
        .insert(projects)
        .values({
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
        })
        .run();
    } catch (error) {
      if (isUnique(error)) throw new StoreError(409, "conflict", "A project with that slug already exists.");
      throw error;
    }
    const project = this.getProject(id);
    if (!project) throw new Error("Project insert failed");
    return project;
  }

  listCards(projectId: string): Card[] {
    return this.db
      .select()
      .from(cards)
      .where(eq(cards.projectId, projectId))
      .orderBy(asc(cards.createdAt))
      .all()
      .map((row) => this.toCard(row));
  }

  getCard(id: string): Card | null {
    const row = this.db.select().from(cards).where(eq(cards.id, id)).get();
    return row ? this.toCard(row) : null;
  }

  createCard(input: CreateCardInput): Card {
    if (!this.getProject(input.projectId)) throw new StoreError(404, "not_found", "Project not found.");
    const now = new Date();
    const cardId = createId("crd");
    const roomId = createId("rom");
    const plan = planWorktree(cardId, input.title);
    this.db.transaction((tx) => {
      tx.insert(cards)
        .values({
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
          createdAt: now,
          updatedAt: now,
        })
        .run();
      tx.insert(rooms)
        .values({
          id: roomId,
          projectId: input.projectId,
          kind: "card",
          title: input.title,
          cardId,
          participantIds: JSON.stringify([LOCAL_PARTICIPANT]),
          createdAt: now,
          updatedAt: now,
        })
        .run();
    });
    const card = this.getCard(cardId);
    if (!card) throw new Error("Card insert failed");
    return card;
  }

  updateCard(id: string, patch: UpdateCardInput): Card {
    const existing = this.getCard(id);
    if (!existing) throw new StoreError(404, "not_found", "Card not found.");
    this.db
      .update(cards)
      .set({
        title: patch.title ?? existing.title,
        body: patch.body ?? existing.body,
        status: patch.status ?? existing.status,
        externalKey: patch.externalKey === undefined ? existing.externalKey : patch.externalKey,
        pullRequestUrl: patch.pullRequestUrl === undefined ? existing.pullRequestUrl : patch.pullRequestUrl,
        pullRequestNumber: patch.pullRequestNumber === undefined ? existing.pullRequestNumber : patch.pullRequestNumber,
        updatedAt: new Date(),
      })
      .where(eq(cards.id, id))
      .run();
    if (patch.title) {
      this.db.update(rooms).set({ title: patch.title, updatedAt: new Date() }).where(eq(rooms.id, existing.roomId)).run();
    }
    const card = this.getCard(id);
    if (!card) throw new Error("Card update failed");
    return card;
  }

  board(projectId: string): Board {
    const project = this.getProject(projectId);
    if (!project) throw new StoreError(404, "not_found", "Project not found.");
    const items = this.listCards(projectId);
    return {
      project,
      columns: CARD_STATUSES.map((status) => ({
        id: status,
        title: CARD_STATUS_LABELS[status],
        cards: items.filter((card) => card.status === status),
      })),
    };
  }

  listRooms(projectId: string, kind?: RoomKind): Room[] {
    const rows = kind
      ? this.db
          .select()
          .from(rooms)
          .where(and(eq(rooms.projectId, projectId), eq(rooms.kind, kind)))
          .orderBy(asc(rooms.createdAt))
          .all()
      : this.db.select().from(rooms).where(eq(rooms.projectId, projectId)).orderBy(asc(rooms.createdAt)).all();
    return rows.map((row) => this.toRoom(row));
  }

  getRoom(id: string): Room | null {
    const row = this.db.select().from(rooms).where(eq(rooms.id, id)).get();
    return row ? this.toRoom(row) : null;
  }

  createRoom(input: CreateRoomInput): Room {
    if (!this.getProject(input.projectId)) throw new StoreError(404, "not_found", "Project not found.");
    const now = new Date();
    const id = createId("rom");
    this.db
      .insert(rooms)
      .values({
        id,
        projectId: input.projectId,
        kind: input.kind,
        title: input.title,
        cardId: null,
        participantIds: JSON.stringify([LOCAL_PARTICIPANT]),
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const room = this.getRoom(id);
    if (!room) throw new Error("Room insert failed");
    return room;
  }

  promoteRoom(roomId: string, input: PromoteRoomInput): { card: Card; room: Room } {
    const existing = this.getRoom(roomId);
    if (!existing) throw new StoreError(404, "not_found", "Room not found.");
    if (existing.kind === "card") throw new StoreError(409, "conflict", "Room is already a card.");
    const now = new Date();
    const cardId = createId("crd");
    const title = input.title ?? existing.title;
    const plan = planWorktree(cardId, title);
    this.db.transaction((tx) => {
      tx.insert(cards)
        .values({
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
          createdAt: now,
          updatedAt: now,
        })
        .run();
      tx.update(rooms)
        .set({ kind: "card", cardId, title, updatedAt: now })
        .where(eq(rooms.id, existing.id))
        .run();
    });
    const card = this.getCard(cardId);
    const room = this.getRoom(existing.id);
    if (!card || !room) throw new Error("Promote failed");
    return { card, room };
  }

  listMessages(roomId: string): Message[] {
    return this.db
      .select()
      .from(messages)
      .where(eq(messages.roomId, roomId))
      .orderBy(asc(messages.createdAt))
      .all()
      .map((row) => this.toMessage(row));
  }

  addMessage(input: {
    roomId: string;
    authorType: Message["authorType"];
    authorId: string;
    authorName: string;
    body: string;
    mentions?: MentionRef[];
    agentRunId?: string | null;
    createdAt?: Date;
  }): Message {
    const id = createId("msg");
    const createdAt = input.createdAt ?? new Date();
    this.db
      .insert(messages)
      .values({
        id,
        roomId: input.roomId,
        authorType: input.authorType,
        authorId: input.authorId,
        authorName: input.authorName,
        body: input.body,
        mentions: JSON.stringify(input.mentions ?? []),
        agentRunId: input.agentRunId ?? null,
        createdAt,
      })
      .run();
    const message = this.db.select().from(messages).where(eq(messages.id, id)).get();
    if (!message) throw new Error("Message insert failed");
    return this.toMessage(message);
  }

  createAgentRun(input: {
    roomId: string;
    cardId: string | null;
    adapterId: string;
    prompt: string;
    status?: AgentRunStatus;
  }): AgentRun {
    const now = new Date();
    const id = createId("run");
    this.db
      .insert(agentRuns)
      .values({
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
      })
      .run();
    const run = this.getAgentRun(id);
    if (!run) throw new Error("Run insert failed");
    return run;
  }

  updateAgentRun(
    id: string,
    patch: {
      status: AgentRunStatus;
      output: string;
      stepCount?: number;
      tokenCount?: number;
    },
  ): AgentRun {
    this.db
      .update(agentRuns)
      .set({
        status: patch.status,
        output: patch.output,
        stepCount: patch.stepCount ?? 0,
        tokenCount: patch.tokenCount ?? 0,
        finishedAt: new Date(),
      })
      .where(eq(agentRuns.id, id))
      .run();
    const run = this.getAgentRun(id);
    if (!run) throw new Error("Run update failed");
    return run;
  }

  getAgentRun(id: string): AgentRun | null {
    const row = this.db.select().from(agentRuns).where(eq(agentRuns.id, id)).get();
    return row ? this.toRun(row) : null;
  }

  addGuardrailEvent(input: {
    agentRunId: string;
    cardId: string | null;
    kind: string;
    decision: GuardrailEvent["decision"];
    subject: string;
    detail: string;
  }): GuardrailEvent {
    const id = createId("evt");
    const createdAt = new Date();
    this.db
      .insert(guardrailEvents)
      .values({
        id,
        agentRunId: input.agentRunId,
        cardId: input.cardId,
        kind: input.kind,
        decision: input.decision,
        subject: input.subject,
        detail: input.detail,
        createdAt,
      })
      .run();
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

  listGuardrailEvents(cardId: string): GuardrailEvent[] {
    return this.db
      .select()
      .from(guardrailEvents)
      .where(eq(guardrailEvents.cardId, cardId))
      .orderBy(asc(guardrailEvents.createdAt))
      .all()
      .map((row) => this.toEvent(row));
  }

  private toProject(row: typeof projects.$inferSelect): Project {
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

  private toCard(row: typeof cards.$inferSelect): Card {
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
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toRoom(row: typeof rooms.$inferSelect): Room {
    return {
      id: row.id,
      projectId: row.projectId,
      kind: asKind(row.kind),
      title: row.title,
      cardId: row.cardId,
      participantIds: parseJson<string[]>(row.participantIds, []),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toMessage(row: typeof messages.$inferSelect): Message {
    const authorType = row.authorType === "agent" || row.authorType === "system" ? row.authorType : "human";
    return {
      id: row.id,
      roomId: row.roomId,
      authorType,
      authorId: row.authorId,
      authorName: row.authorName,
      body: row.body,
      mentions: parseJson<MentionRef[]>(row.mentions, []),
      agentRunId: row.agentRunId,
      createdAt: iso(row.createdAt),
    };
  }

  private toRun(row: typeof agentRuns.$inferSelect): AgentRun {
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

  private toEvent(row: typeof guardrailEvents.$inferSelect): GuardrailEvent {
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
}

function isUnique(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE";
}
