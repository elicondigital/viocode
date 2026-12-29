import {
  postgresSchema,
  sqliteSchema,
  type DatabaseHandle,
} from "@viocode/db";
import {
  DEFAULT_BOARD_COLUMNS,
  createId,
  planWorktree,
  slugify,
  type AgentEnvVar,
  type AgentMemory,
  type AgentProfile,
  type AgentRun,
  type AgentRunStatus,
  type CardAgentBadge,
  type ContributorType,
  type MemoryTier,
  type ProjectAgentRole,
  type AppSettings,
  type ApprovalRequest,
  type ApprovalStatus,
  type Board,
  type BoardQuery,
  type Card,
  type CardStatus,
  type CreateAgentInput,
  type CreateCardInput,
  type CreateMemoryInput,
  type CreateProjectGroupInput,
  type CreateProjectInput,
  type CreateReviewCommentInput,
  type CreateDmInput,
  type CreateRoomInput,
  type DmCandidate,
  type GitProviderId,
  type GitSyncDirection,
  type GuardrailEvent,
  type IssueTrackerId,
  type JiraAuthMode,
  type MemoryScope,
  type UpdateMemoryInput,
  type ActiveAgentRun,
  type MentionRef,
  type Message,
  type MessageAttachment,
  type MessageReactionSummary,
  type Organization,
  type SavedMessage,
  type OrganizationKind,
  type OrganizationMember,
  type OrganizationRole,
  type Project,
  type ProjectGroup,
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
  type UpdateProjectGroupInput,
  type UpdateProjectInput,
  type UpdateRoomInput,
  type UpdateSettingsInput,
  type UpdateWorkflowInput,
  type UpsertGitIntegrationInput,
  type UpsertJiraConfigInput,
  type UpsertProviderInput,
  type UserAccount,
  type UserRole,
  type WorkflowColumn,
} from "@viocode/core";
import { agentDmPairKey, userDmPairKey } from "@viocode/db";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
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

function activityMs(value: Date | string | number | null | undefined): number {
  if (value == null) return 0;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function asStatus(value: string): CardStatus {
  return value.trim() || "backlog";
}

function asOrgKind(value: string): OrganizationKind {
  return value === "organization" ? "organization" : "personal";
}

function asOrgRole(value: string): OrganizationRole {
  if (value === "owner" || value === "admin") return value;
  return "member";
}

const INVITE_WORDS = [
  "amber",
  "cedar",
  "coral",
  "delta",
  "ember",
  "falcon",
  "harbor",
  "ivory",
  "jade",
  "maple",
  "nova",
  "olive",
  "pine",
  "quartz",
  "river",
  "summit",
];

export function createInviteCode(): string {
  const left = INVITE_WORDS[Math.floor(Math.random() * INVITE_WORDS.length)] ?? "amber";
  const right = INVITE_WORDS[Math.floor(Math.random() * INVITE_WORDS.length)] ?? "cedar";
  const suffix = Math.floor(Math.random() * 90 + 10).toString();
  return `${left}-${right}-${suffix}`;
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

function asTier(value: string | null | undefined): MemoryTier {
  if (value === "consciousness" || value === "collective") return value;
  return "memory";
}

function asContributorType(value: string | null | undefined): ContributorType | null {
  if (value === "user" || value === "agent") return value;
  return null;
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

  async listProjects(organizationId?: string): Promise<Project[]> {
    const { projects } = this.t();
    const query = organizationId
      ? this.db.select().from(projects).where(eq(projects.organizationId, organizationId)).orderBy(asc(projects.createdAt))
      : this.db.select().from(projects).orderBy(asc(projects.createdAt));
    const rows = await many<typeof projects.$inferSelect>(this.dialect, query);
    return rows.map((row) => this.toProject(row));
  }

  async getProject(id: string | null | undefined): Promise<Project | null> {
    if (!id) return null;
    const { projects } = this.t();
    const row = await one<typeof projects.$inferSelect>(this.dialect, this.db.select().from(projects).where(eq(projects.id, id)));
    return row ? this.toProject(row) : null;
  }

  async createProject(input: CreateProjectInput, organizationId?: string | null): Promise<Project> {
    const { projects } = this.t();
    const now = new Date();
    const id = createId("prj");
    const groupId = await this.resolveProjectGroupId(organizationId ?? null, input.groupId);
    try {
      await run(
        this.dialect,
        this.db.insert(projects).values({
          id,
          organizationId: organizationId ?? null,
          name: input.name,
          slug: input.slug ?? slugify(input.name),
          description: input.description ?? "",
          repoRoot: input.repoRoot ?? null,
          gitProvider: input.gitProvider ?? null,
          gitRemote: input.gitRemote ?? null,
          issueTracker: input.issueTracker ?? "native",
          groupId,
          createdAt: now,
          updatedAt: now,
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new StoreError(409, "conflict", "A project with that slug already exists.");
      throw error;
    }
    await this.ensureDefaultWorkflow(id);
    const project = await this.getProject(id);
    if (!project) throw new Error("Project insert failed");
    return project;
  }

  async updateProject(id: string, patch: UpdateProjectInput): Promise<Project> {
    const existing = await this.getProject(id);
    if (!existing) throw new StoreError(404, "not_found", "Project not found.");
    const { projects } = this.t();
    const groupId =
      patch.groupId === undefined ? existing.groupId : await this.resolveProjectGroupId(existing.organizationId, patch.groupId);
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
          groupId,
          updatedAt: new Date(),
        })
        .where(eq(projects.id, id)),
    );
    const project = await this.getProject(id);
    if (!project) throw new Error("Project update failed");
    return project;
  }

  async listProjectAttachmentPaths(projectId: string): Promise<string[]> {
    const rooms = await this.listProjectOwnedRooms(projectId);
    if (rooms.length === 0) return [];
    const { messageAttachments } = this.t();
    const rows = await many<typeof messageAttachments.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(messageAttachments)
        .where(inArray(messageAttachments.roomId, rooms.map((room) => room.id))),
    );
    return rows.map((row) => row.storagePath);
  }

  async cancelRunningRunsForProject(projectId: string): Promise<number> {
    const rooms = await this.listProjectOwnedRooms(projectId);
    if (rooms.length === 0) return 0;
    const { agentRuns } = this.t();
    const roomIds = rooms.map((room) => room.id);
    const running = await many<typeof agentRuns.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(agentRuns)
        .where(and(inArray(agentRuns.roomId, roomIds), inArray(agentRuns.status, ["running", "queued"]))),
    );
    if (running.length === 0) return 0;
    await run(
      this.dialect,
      this.db
        .update(agentRuns)
        .set({
          status: "cancelled",
          output: "Cancelled because the board was deleted.",
          finishedAt: new Date(),
        })
        .where(and(inArray(agentRuns.roomId, roomIds), inArray(agentRuns.status, ["running", "queued"]))),
    );
    return running.length;
  }

  async deleteProject(id: string): Promise<void> {
    const existing = await this.getProject(id);
    if (!existing) throw new StoreError(404, "not_found", "Project not found.");
    const {
      rooms,
      messages,
      agentRuns,
      guardrailEvents,
      reviewComments,
      approvalRequests,
      cards,
      messageReactions,
      savedMessages,
      messageAttachments,
      userRoomPaths,
      boardColumns,
      projectAgentRoles,
      projectMembers,
      projectGitIntegrations,
      projectJiraConfigs,
      userProjectPaths,
      agentMemories,
      projects,
    } = this.t();
    const projectRooms = await this.listProjectOwnedRooms(id);
    const roomIds = projectRooms.map((room) => room.id);
    const projectCards = await this.listCards(id);
    const cardIds = projectCards.map((card) => card.id);

    await this.transaction(async (tx) => {
      if (roomIds.length > 0) {
        const runs = await many<typeof agentRuns.$inferSelect>(
          this.dialect,
          tx.select().from(agentRuns).where(inArray(agentRuns.roomId, roomIds)),
        );
        const runIds = runs.map((row) => row.id);
        if (runIds.length > 0) {
          await run(this.dialect, tx.delete(guardrailEvents).where(inArray(guardrailEvents.agentRunId, runIds)));
        }
        const roomMessages = await many<typeof messages.$inferSelect>(
          this.dialect,
          tx.select().from(messages).where(inArray(messages.roomId, roomIds)),
        );
        const messageIds = roomMessages.map((row) => row.id);
        if (messageIds.length > 0) {
          await run(this.dialect, tx.delete(messageReactions).where(inArray(messageReactions.messageId, messageIds)));
          await run(this.dialect, tx.delete(savedMessages).where(inArray(savedMessages.messageId, messageIds)));
        }
        await run(this.dialect, tx.delete(savedMessages).where(inArray(savedMessages.roomId, roomIds)));
        await run(this.dialect, tx.delete(messageAttachments).where(inArray(messageAttachments.roomId, roomIds)));
        await run(this.dialect, tx.delete(reviewComments).where(inArray(reviewComments.roomId, roomIds)));
        await run(this.dialect, tx.delete(approvalRequests).where(inArray(approvalRequests.roomId, roomIds)));
        await run(this.dialect, tx.delete(userRoomPaths).where(inArray(userRoomPaths.roomId, roomIds)));
        await run(this.dialect, tx.delete(messages).where(inArray(messages.roomId, roomIds)));
        await run(this.dialect, tx.delete(agentRuns).where(inArray(agentRuns.roomId, roomIds)));
        await run(
          this.dialect,
          tx
            .update(agentMemories)
            .set({ sourceRoomId: null, updatedAt: new Date() })
            .where(inArray(agentMemories.sourceRoomId, roomIds)),
        );
      }
      if (cardIds.length > 0) {
        await run(this.dialect, tx.delete(reviewComments).where(inArray(reviewComments.cardId, cardIds)));
        await run(this.dialect, tx.delete(approvalRequests).where(inArray(approvalRequests.cardId, cardIds)));
        await run(
          this.dialect,
          tx
            .update(agentMemories)
            .set({ sourceCardId: null, updatedAt: new Date() })
            .where(inArray(agentMemories.sourceCardId, cardIds)),
        );
      }
      await run(this.dialect, tx.delete(approvalRequests).where(eq(approvalRequests.projectId, id)));
      if (roomIds.length > 0) {
        await run(this.dialect, tx.update(rooms).set({ cardId: null }).where(inArray(rooms.id, roomIds)));
      }
      await run(this.dialect, tx.delete(cards).where(eq(cards.projectId, id)));
      if (roomIds.length > 0) {
        await run(this.dialect, tx.delete(rooms).where(inArray(rooms.id, roomIds)));
      }
      await run(
        this.dialect,
        tx
          .update(agentMemories)
          .set({ projectId: null, updatedAt: new Date() })
          .where(eq(agentMemories.projectId, id)),
      );
      await run(this.dialect, tx.delete(boardColumns).where(eq(boardColumns.projectId, id)));
      await run(this.dialect, tx.delete(projectAgentRoles).where(eq(projectAgentRoles.projectId, id)));
      await run(this.dialect, tx.delete(projectMembers).where(eq(projectMembers.projectId, id)));
      await run(this.dialect, tx.delete(projectGitIntegrations).where(eq(projectGitIntegrations.projectId, id)));
      await run(this.dialect, tx.delete(projectJiraConfigs).where(eq(projectJiraConfigs.projectId, id)));
      await run(this.dialect, tx.delete(userProjectPaths).where(eq(userProjectPaths.projectId, id)));
      await run(this.dialect, tx.delete(projects).where(eq(projects.id, id)));
    });
  }

  private async listProjectOwnedRooms(projectId: string): Promise<Room[]> {
    const { rooms } = this.t();
    const rows = await many<typeof rooms.$inferSelect>(
      this.dialect,
      this.db.select().from(rooms).where(eq(rooms.projectId, projectId)),
    );
    return rows.map((row) => this.toRoom(row)).filter((room) => room.kind !== "dm");
  }

  async listProjectGroups(organizationId: string): Promise<ProjectGroup[]> {
    const { projectGroups } = this.t();
    const rows = await many<typeof projectGroups.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(projectGroups)
        .where(eq(projectGroups.organizationId, organizationId))
        .orderBy(asc(projectGroups.position), asc(projectGroups.createdAt)),
    );
    return rows.map((row) => this.toProjectGroup(row));
  }

  async getProjectGroup(id: string | null | undefined): Promise<ProjectGroup | null> {
    if (!id) return null;
    const { projectGroups } = this.t();
    const row = await one<typeof projectGroups.$inferSelect>(
      this.dialect,
      this.db.select().from(projectGroups).where(eq(projectGroups.id, id)),
    );
    return row ? this.toProjectGroup(row) : null;
  }

  async createProjectGroup(organizationId: string, input: CreateProjectGroupInput): Promise<ProjectGroup> {
    const { projectGroups } = this.t();
    const existing = await this.listProjectGroups(organizationId);
    const now = new Date();
    const id = createId("pgr");
    const position = existing.reduce((max, group) => Math.max(max, group.position), -1) + 1;
    try {
      await run(
        this.dialect,
        this.db.insert(projectGroups).values({
          id,
          organizationId,
          name: input.name,
          position,
          createdAt: now,
          updatedAt: now,
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new StoreError(409, "conflict", "A group with that name already exists.");
      throw error;
    }
    const group = await this.getProjectGroup(id);
    if (!group) throw new Error("Project group insert failed");
    return group;
  }

  async updateProjectGroup(id: string, patch: UpdateProjectGroupInput): Promise<ProjectGroup> {
    const existing = await this.getProjectGroup(id);
    if (!existing) throw new StoreError(404, "not_found", "Group not found.");
    const { projectGroups } = this.t();
    try {
      await run(
        this.dialect,
        this.db
          .update(projectGroups)
          .set({
            name: patch.name ?? existing.name,
            updatedAt: new Date(),
          })
          .where(eq(projectGroups.id, id)),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new StoreError(409, "conflict", "A group with that name already exists.");
      throw error;
    }
    const group = await this.getProjectGroup(id);
    if (!group) throw new Error("Project group update failed");
    return group;
  }

  async deleteProjectGroup(id: string): Promise<void> {
    const existing = await this.getProjectGroup(id);
    if (!existing) throw new StoreError(404, "not_found", "Group not found.");
    const { projectGroups, projects } = this.t();
    await run(this.dialect, this.db.update(projects).set({ groupId: null, updatedAt: new Date() }).where(eq(projects.groupId, id)));
    await run(this.dialect, this.db.delete(projectGroups).where(eq(projectGroups.id, id)));
  }

  private async resolveProjectGroupId(organizationId: string | null, groupId: string | null | undefined): Promise<string | null> {
    if (groupId === undefined || groupId === null) return null;
    if (!organizationId) throw new StoreError(400, "invalid", "This project cannot join a group.");
    const group = await this.getProjectGroup(groupId);
    if (!group || group.organizationId !== organizationId) throw new StoreError(404, "not_found", "Group not found.");
    return group.id;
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
    const status = await this.requireColumnKey(input.projectId, input.status ?? "backlog");
    const now = new Date();
    const cardId = createId("crd");
    const roomId = createId("rom");
    const plan = planWorktree(cardId, input.title);
    const project = await this.getProject(input.projectId);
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
          spec: input.spec ?? "",
          plan: input.plan ?? "",
          status,
          externalKey: null,
          branchName: plan.branchName,
          worktreePath: plan.worktreePath,
          pullRequestUrl: null,
          pullRequestNumber: null,
          pullRequestStatus: null,
          externalTracker: null,
          externalUrl: null,
          reviewReady: false,
          createdAt: now,
          updatedAt: now,
          lastActivityAt: now,
        }),
      );
      await run(
        this.dialect,
        tx.insert(rooms).values({
          id: roomId,
          organizationId: project?.organizationId ?? null,
          projectId: input.projectId,
          kind: "card",
          title: input.title,
          cardId,
          participantIds: this.jsonValue([LOCAL_PARTICIPANT]),
          workingDir: null,
          dmUserId: null,
          dmPeerKind: null,
          dmPeerId: null,
          dmPairKey: null,
          createdAt: now,
          updatedAt: now,
          lastActivityAt: now,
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
    const status = patch.status ? await this.requireColumnKey(existing.projectId, patch.status) : existing.status;
    const { cards, rooms } = this.t();
    await run(
      this.dialect,
      this.db
        .update(cards)
        .set({
          title: patch.title ?? existing.title,
          body: patch.body ?? existing.body,
          spec: patch.spec ?? existing.spec,
          plan: patch.plan ?? existing.plan,
          status,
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
      await run(this.dialect, this.db.update(rooms).set({ title: patch.title }).where(eq(rooms.id, existing.roomId)));
    }
    await this.touchRoomActivity(existing.roomId);
    const card = await this.getCard(id);
    if (!card) throw new Error("Card update failed");
    return card;
  }

  async board(projectId: string, query: BoardQuery = {}): Promise<Board> {
    const project = await this.getProject(projectId);
    if (!project) throw new StoreError(404, "not_found", "Project not found.");
    const workflow = await this.listWorkflow(projectId);
    const q = query.q?.trim() ?? "";
    const totals = await this.countCardsByStatus(projectId, q);
    const active = project.organizationId ? await this.listActiveRuns(project.organizationId) : [];
    const columns = [];
    for (const column of workflow) {
      const total = totals.get(column.key) ?? 0;
      if (query.status && query.status !== column.key) {
        columns.push({
          id: column.key,
          title: column.label,
          color: column.color,
          cards: [],
          total,
          hasMore: false,
        });
        continue;
      }
      const limit = query.limits?.[column.key] ?? query.limit;
      const offset = query.status === column.key ? Math.max(0, query.offset ?? 0) : 0;
      const page = await this.listBoardCards(projectId, column.key, { q, limit, offset });
      const cards = await this.hydrateBoardCards(page, projectId, active);
      columns.push({
        id: column.key,
        title: column.label,
        color: column.color,
        cards,
        total,
        hasMore: limit != null ? offset + cards.length < total : false,
      });
    }
    return { project, columns };
  }

  private cardSearchFilter(q: string) {
    const { cards } = this.t();
    const needle = `%${q.toLowerCase()}%`;
    return or(
      sql`lower(${cards.title}) like ${needle}`,
      sql`lower(${cards.body}) like ${needle}`,
      sql`lower(${cards.spec}) like ${needle}`,
      sql`lower(${cards.plan}) like ${needle}`,
      sql`lower(coalesce(${cards.externalKey}, '')) like ${needle}`,
      sql`lower(${cards.branchName}) like ${needle}`,
    );
  }

  private async countCardsByStatus(projectId: string, q: string): Promise<Map<string, number>> {
    const { cards } = this.t();
    const filters = [eq(cards.projectId, projectId)];
    if (q) filters.push(this.cardSearchFilter(q)!);
    const rows = await many<{ status: string; total: number | string }>(
      this.dialect,
      this.db
        .select({ status: cards.status, total: sql<number>`count(*)` })
        .from(cards)
        .where(and(...filters))
        .groupBy(cards.status),
    );
    return new Map(rows.map((row) => [row.status, Number(row.total)]));
  }

  private async listBoardCards(
    projectId: string,
    status: string,
    options: { q: string; limit?: number; offset: number },
  ): Promise<Card[]> {
    const { cards } = this.t();
    const filters = [eq(cards.projectId, projectId), eq(cards.status, status)];
    if (options.q) filters.push(this.cardSearchFilter(options.q)!);
    let query = this.db
      .select()
      .from(cards)
      .where(and(...filters))
      .orderBy(desc(cards.lastActivityAt), desc(cards.createdAt), desc(cards.id));
    if (options.limit != null) query = query.limit(Math.max(1, options.limit)).offset(options.offset);
    const rows = await many<typeof cards.$inferSelect>(this.dialect, query);
    return rows.map((row) => this.toCard(row));
  }

  private async hydrateBoardCards(items: Card[], projectId: string, active: ActiveAgentRun[]): Promise<Card[]> {
    if (items.length === 0) return [];
    const badges = await this.listCardAgentBadgesForCards(
      items.map((card) => card.id),
      projectId,
    );
    const counts = await this.countRoomMessagesForRooms(items.map((card) => card.roomId));
    return items.map((card) => {
      const live = active.find((run) => run.roomId === card.roomId);
      return {
        ...card,
        agents: badges.get(card.id) ?? [],
        messageCount: counts.get(card.roomId) ?? 0,
        liveHandle: live?.handle ?? null,
        liveName: live?.name ?? null,
      };
    });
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
            .orderBy(desc(rooms.lastActivityAt), desc(rooms.createdAt)),
        )
      : await many<typeof rooms.$inferSelect>(
          this.dialect,
          this.db.select().from(rooms).where(eq(rooms.projectId, projectId)).orderBy(desc(rooms.lastActivityAt), desc(rooms.createdAt)),
        );
    return rows.map((row) => this.toRoom(row)).filter((room) => room.kind !== "dm");
  }

  async listDirectMessages(organizationId: string, userId: string): Promise<Room[]> {
    const { rooms } = this.t();
    const rows = await many<typeof rooms.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(rooms)
        .where(and(eq(rooms.organizationId, organizationId), eq(rooms.kind, "dm")))
        .orderBy(desc(rooms.lastActivityAt), desc(rooms.updatedAt)),
    );
    const visible: Room[] = [];
    for (const row of rows) {
      const room = this.toRoom(row);
      if (this.userParticipatesInDm(room, userId)) visible.push(await this.presentDm(room, userId));
    }
    return visible;
  }

  async listDmCandidates(organizationId: string, userId: string): Promise<DmCandidate[]> {
    const existing = await this.listDirectMessages(organizationId, userId);
    const agents = await this.listAgents(organizationId);
    const members = await this.listOrganizationMembers(organizationId);
    const candidates: DmCandidate[] = [];
    for (const agent of agents) {
      const match = existing.find((room) => room.dmPeerKind === "agent" && room.dmPeerId === agent.id);
      candidates.push({
        peerKind: "agent",
        peerId: agent.id,
        name: agent.name,
        handle: agent.handle,
        avatarUrl: agent.avatarUrl,
        existingRoomId: match?.id ?? null,
      });
    }
    for (const member of members) {
      if (member.userId === userId) continue;
      const match = existing.find(
        (room) =>
          room.dmPeerKind === "user" &&
          (room.dmPeerId === member.userId || room.dmUserId === member.userId) &&
          room.participantIds.includes(member.userId),
      );
      candidates.push({
        peerKind: "user",
        peerId: member.userId,
        name: member.displayName,
        handle: member.handle,
        avatarUrl: null,
        existingRoomId: match?.id ?? null,
      });
    }
    return candidates;
  }

  async openDirectMessage(organizationId: string, userId: string, input: CreateDmInput): Promise<Room> {
    if (input.peerKind === "user" && input.peerId === userId) {
      throw new StoreError(400, "invalid", "You cannot start a direct message with yourself.");
    }
    const pairKey =
      input.peerKind === "agent"
        ? agentDmPairKey(organizationId, userId, input.peerId)
        : userDmPairKey(organizationId, userId, input.peerId);
    const existing = await this.getRoomByPairKey(pairKey);
    if (existing) {
      if (!this.userParticipatesInDm(existing, userId)) throw new StoreError(404, "not_found", "Room not found.");
      return this.presentDm(existing, userId);
    }

    let title = "Direct message";
    let participantIds = [userId];
    let dmUserId = userId;
    let dmPeerId = input.peerId;
    if (input.peerKind === "agent") {
      const agent = await this.getAgent(input.peerId);
      if (!agent || agent.organizationId !== organizationId) throw new StoreError(404, "not_found", "Agent not found.");
      title = agent.name;
    } else {
      const member = await this.getOrganizationMember(organizationId, input.peerId);
      const peer = await this.getUser(input.peerId);
      if (!member || !peer) throw new StoreError(404, "not_found", "Teammate not found.");
      title = peer.displayName;
      const ordered = [userId, input.peerId].sort();
      participantIds = ordered;
      dmUserId = ordered[0]!;
      dmPeerId = ordered[1]!;
    }

    const now = new Date();
    const id = createId("rom");
    const { rooms } = this.t();
    try {
      await run(
        this.dialect,
        this.db.insert(rooms).values({
          id,
          organizationId,
          projectId: null,
          kind: "dm",
          title,
          cardId: null,
          participantIds: this.jsonValue(participantIds),
          workingDir: null,
          dmUserId,
          dmPeerKind: input.peerKind,
          dmPeerId,
          dmPairKey: pairKey,
          createdAt: now,
          updatedAt: now,
          lastActivityAt: now,
        }),
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const raced = await this.getRoomByPairKey(pairKey);
      if (raced && this.userParticipatesInDm(raced, userId)) return this.presentDm(raced, userId);
      throw error;
    }
    const room = await this.getRoom(id);
    if (!room) throw new Error("Direct message insert failed");
    return this.presentDm(room, userId);
  }

  async getRoomByPairKey(pairKey: string): Promise<Room | null> {
    const { rooms } = this.t();
    const row = await one<typeof rooms.$inferSelect>(this.dialect, this.db.select().from(rooms).where(eq(rooms.dmPairKey, pairKey)));
    return row ? this.toRoom(row) : null;
  }

  userParticipatesInDm(room: Room, userId: string): boolean {
    if (room.kind !== "dm") return false;
    if (room.participantIds.includes(userId)) return true;
    if (room.dmUserId === userId) return true;
    if (room.dmPeerKind === "user" && room.dmPeerId === userId) return true;
    return false;
  }

  async roomOrganizationId(room: Room): Promise<string | null> {
    if (room.organizationId) return room.organizationId;
    if (!room.projectId) return null;
    return (await this.getProject(room.projectId))?.organizationId ?? null;
  }

  async userCanAccessRoom(room: Room, userId: string, organizationId: string): Promise<boolean> {
    const roomOrg = await this.roomOrganizationId(room);
    if (!roomOrg || roomOrg !== organizationId) return false;
    if (room.kind === "dm") return this.userParticipatesInDm(room, userId);
    const member = await this.getOrganizationMember(organizationId, userId);
    return Boolean(member);
  }

  async presentDm(room: Room, viewerId: string): Promise<Room> {
    if (room.kind !== "dm") return room;
    if (room.dmPeerKind === "agent" && room.dmPeerId) {
      const agent = await this.getAgent(room.dmPeerId);
      return {
        ...room,
        title: agent?.name ?? room.title,
        dmPeerName: agent?.name ?? room.title,
        dmPeerHandle: agent?.handle ?? null,
        dmPeerAvatarUrl: agent?.avatarUrl ?? null,
      };
    }
    const peerId = room.dmUserId === viewerId ? room.dmPeerId : room.dmUserId;
    const peer = peerId ? await this.getUser(peerId) : null;
    return {
      ...room,
      title: peer?.displayName ?? room.title,
      dmPeerName: peer?.displayName ?? room.title,
      dmPeerHandle: peer?.handle ?? null,
      dmPeerAvatarUrl: null,
    };
  }

  async getRoom(id: string): Promise<Room | null> {
    const { rooms } = this.t();
    const row = await one<typeof rooms.$inferSelect>(this.dialect, this.db.select().from(rooms).where(eq(rooms.id, id)));
    return row ? this.toRoom(row) : null;
  }

  async createRoom(input: CreateRoomInput): Promise<Room> {
    const project = await this.getProject(input.projectId);
    if (!project) throw new StoreError(404, "not_found", "Project not found.");
    const now = new Date();
    const id = createId("rom");
    const { rooms } = this.t();
    await run(
      this.dialect,
      this.db.insert(rooms).values({
        id,
        organizationId: project.organizationId,
        projectId: input.projectId,
        kind: input.kind,
        title: input.title,
        cardId: null,
        participantIds: this.jsonValue([LOCAL_PARTICIPANT]),
        workingDir: input.workingDir?.trim() ? input.workingDir.trim() : null,
        dmUserId: null,
        dmPeerKind: null,
        dmPeerId: null,
        dmPairKey: null,
        createdAt: now,
        updatedAt: now,
        lastActivityAt: now,
      }),
    );
    const room = await this.getRoom(id);
    if (!room) throw new Error("Room insert failed");
    return room;
  }

  async updateRoom(id: string, patch: UpdateRoomInput): Promise<Room> {
    const existing = await this.getRoom(id);
    if (!existing) throw new StoreError(404, "not_found", "Room not found.");
    const { rooms } = this.t();
    await run(
      this.dialect,
      this.db
        .update(rooms)
        .set({
          title: patch.title ?? existing.title,
          workingDir: patch.workingDir === undefined ? existing.workingDir : patch.workingDir?.trim() ? patch.workingDir.trim() : null,
          updatedAt: new Date(),
        })
        .where(eq(rooms.id, id)),
    );
    await this.touchRoomActivity(id);
    const room = await this.getRoom(id);
    if (!room) throw new Error("Room update failed");
    return room;
  }

  async deleteRoom(id: string): Promise<void> {
    const existing = await this.getRoom(id);
    if (!existing) throw new StoreError(404, "not_found", "Room not found.");
    const { rooms, messages, agentRuns, guardrailEvents, reviewComments, approvalRequests, cards, messageReactions, savedMessages, messageAttachments } =
      this.t();
    const runs = await many<typeof agentRuns.$inferSelect>(
      this.dialect,
      this.db.select().from(agentRuns).where(eq(agentRuns.roomId, id)),
    );
    for (const runRow of runs) {
      await run(this.dialect, this.db.delete(guardrailEvents).where(eq(guardrailEvents.agentRunId, runRow.id)));
    }
    const roomMessages = await many<typeof messages.$inferSelect>(
      this.dialect,
      this.db.select().from(messages).where(eq(messages.roomId, id)),
    );
    const messageIds = roomMessages.map((row) => row.id);
    if (messageIds.length > 0) {
      await run(this.dialect, this.db.delete(messageReactions).where(inArray(messageReactions.messageId, messageIds)));
      await run(this.dialect, this.db.delete(savedMessages).where(inArray(savedMessages.messageId, messageIds)));
    }
    await run(this.dialect, this.db.delete(savedMessages).where(eq(savedMessages.roomId, id)));
    await run(this.dialect, this.db.delete(messageAttachments).where(eq(messageAttachments.roomId, id)));
    await run(this.dialect, this.db.delete(reviewComments).where(eq(reviewComments.roomId, id)));
    await run(this.dialect, this.db.delete(approvalRequests).where(eq(approvalRequests.roomId, id)));
    await run(this.dialect, this.db.delete(messages).where(eq(messages.roomId, id)));
    await run(this.dialect, this.db.delete(agentRuns).where(eq(agentRuns.roomId, id)));
    if (existing.cardId) {
      await run(this.dialect, this.db.delete(reviewComments).where(eq(reviewComments.cardId, existing.cardId)));
      await run(this.dialect, this.db.delete(approvalRequests).where(eq(approvalRequests.cardId, existing.cardId)));
      await run(this.dialect, this.db.update(rooms).set({ cardId: null }).where(eq(rooms.id, id)));
      await run(this.dialect, this.db.delete(cards).where(eq(cards.id, existing.cardId)));
    }
    await run(this.dialect, this.db.delete(rooms).where(eq(rooms.id, id)));
  }

  async promoteRoom(roomId: string, input: PromoteRoomInput): Promise<{ card: Card; room: Room }> {
    const existing = await this.getRoom(roomId);
    if (!existing) throw new StoreError(404, "not_found", "Room not found.");
    if (existing.kind === "card") throw new StoreError(409, "conflict", "Room is already a card.");
    if (existing.kind === "dm" || !existing.projectId) {
      throw new StoreError(400, "invalid", "Direct messages cannot be turned into cards.");
    }
    const now = new Date();
    const cardId = createId("crd");
    const title = input.title ?? existing.title;
    const plan = planWorktree(cardId, title);
    const status = await this.requireColumnKey(existing.projectId, input.status ?? "backlog");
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
          spec: "",
          plan: "",
          status,
          externalKey: null,
          branchName: plan.branchName,
          worktreePath: plan.worktreePath,
          pullRequestUrl: null,
          pullRequestNumber: null,
          pullRequestStatus: null,
          externalTracker: null,
          externalUrl: null,
          reviewReady: false,
          createdAt: now,
          updatedAt: now,
          lastActivityAt: now,
        }),
      );
      await run(
        this.dialect,
        tx.update(rooms).set({ kind: "card", cardId, title, updatedAt: now, lastActivityAt: now }).where(eq(rooms.id, existing.id)),
      );
    });
    const card = await this.getCard(cardId);
    const room = await this.getRoom(existing.id);
    if (!card || !room) throw new Error("Promote failed");
    return { card, room };
  }

  async countRoomMessages(roomId: string): Promise<number> {
    const counts = await this.countRoomMessagesForRooms([roomId]);
    return counts.get(roomId) ?? 0;
  }

  private async countRoomMessagesForRooms(roomIds: string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (roomIds.length === 0) return counts;
    const { messages } = this.t();
    const rows = await many<{ roomId: string; total: number | string }>(
      this.dialect,
      this.db
        .select({ roomId: messages.roomId, total: sql<number>`count(*)` })
        .from(messages)
        .where(and(inArray(messages.roomId, roomIds), isNull(messages.parentMessageId)))
        .groupBy(messages.roomId),
    );
    for (const row of rows) counts.set(row.roomId, Number(row.total));
    return counts;
  }

  async touchRoomActivity(roomId: string, at = new Date()): Promise<void> {
    const room = await this.getRoom(roomId);
    if (!room) return;
    const previous = Date.parse(room.lastActivityAt || room.updatedAt) || 0;
    const latest = await this.latestProjectActivity(room.projectId);
    const next = new Date(Math.max(at.getTime(), previous + 1, latest + 1));
    const { rooms, cards } = this.t();
    await run(
      this.dialect,
      this.db.update(rooms).set({ updatedAt: next, lastActivityAt: next }).where(eq(rooms.id, roomId)),
    );
    if (room.cardId) {
      await run(
        this.dialect,
        this.db.update(cards).set({ updatedAt: next, lastActivityAt: next }).where(eq(cards.id, room.cardId)),
      );
    }
  }

  private async latestProjectActivity(projectId: string | null): Promise<number> {
    if (!projectId) return 0;
    const { cards, rooms } = this.t();
    const cardRow = await one<{ latest: Date | number | string | null }>(
      this.dialect,
      this.db.select({ latest: sql<Date | number | string | null>`max(${cards.lastActivityAt})` }).from(cards).where(eq(cards.projectId, projectId)),
    );
    const roomRow = await one<{ latest: Date | number | string | null }>(
      this.dialect,
      this.db.select({ latest: sql<Date | number | string | null>`max(${rooms.lastActivityAt})` }).from(rooms).where(eq(rooms.projectId, projectId)),
    );
    return Math.max(activityMs(cardRow?.latest), activityMs(roomRow?.latest));
  }

  async listMessages(roomId: string, userId?: string): Promise<Message[]> {
    const { messages } = this.t();
    const rows = await many<typeof messages.$inferSelect>(
      this.dialect,
      this.db.select().from(messages).where(eq(messages.roomId, roomId)).orderBy(asc(messages.createdAt)),
    );
    return this.hydrateMessages(rows, userId);
  }

  async listRecentMessages(roomId: string, limit: number, userId?: string): Promise<Message[]> {
    const { messages } = this.t();
    const rows = await many<typeof messages.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(messages)
        .where(eq(messages.roomId, roomId))
        .orderBy(desc(messages.createdAt))
        .limit(Math.max(1, limit)),
    );
    return this.hydrateMessages(rows.reverse(), userId);
  }

  async listRecentRootMessages(roomId: string, limit: number, userId?: string): Promise<Message[]> {
    const { messages } = this.t();
    const rows = await many<typeof messages.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(messages)
        .where(and(eq(messages.roomId, roomId), isNull(messages.parentMessageId)))
        .orderBy(desc(messages.createdAt))
        .limit(Math.max(1, limit)),
    );
    return this.hydrateMessages(rows.reverse(), userId);
  }

  async listRootMessages(roomId: string, userId?: string): Promise<Message[]> {
    const { messages } = this.t();
    const rows = await many<typeof messages.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(messages)
        .where(and(eq(messages.roomId, roomId), isNull(messages.parentMessageId)))
        .orderBy(asc(messages.createdAt)),
    );
    return this.hydrateMessages(rows, userId);
  }

  async listThreadReplies(parentMessageId: string, userId?: string): Promise<Message[]> {
    const { messages } = this.t();
    const rows = await many<typeof messages.$inferSelect>(
      this.dialect,
      this.db.select().from(messages).where(eq(messages.parentMessageId, parentMessageId)).orderBy(asc(messages.createdAt)),
    );
    return this.hydrateMessages(rows, userId);
  }

  async getMessage(id: string, userId?: string): Promise<Message | null> {
    const { messages } = this.t();
    const row = await one<typeof messages.$inferSelect>(this.dialect, this.db.select().from(messages).where(eq(messages.id, id)));
    if (!row) return null;
    const [hydrated] = await this.hydrateMessages([row], userId);
    return hydrated ?? null;
  }

  async addMessage(input: {
    roomId: string;
    authorType: Message["authorType"];
    authorId: string;
    authorName: string;
    body: string;
    mentions?: MentionRef[];
    agentRunId?: string | null;
    parentMessageId?: string | null;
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
        parentMessageId: input.parentMessageId ?? null,
        createdAt,
      }),
    );
    const message = await this.getMessage(id, input.authorType === "human" ? input.authorId : undefined);
    if (!message) throw new Error("Message insert failed");
    await this.touchRoomActivity(input.roomId, createdAt);
    return message;
  }

  async resolveThreadParent(roomId: string, parentMessageId: string): Promise<string> {
    const parent = await this.getMessage(parentMessageId);
    if (!parent || parent.roomId !== roomId) throw new StoreError(404, "not_found", "Parent message not found.");
    return parent.parentMessageId ?? parent.id;
  }

  async toggleReaction(messageId: string, userId: string, emoji: string): Promise<MessageReactionSummary[]> {
    const message = await this.getMessage(messageId);
    if (!message) throw new StoreError(404, "not_found", "Message not found.");
    const { messageReactions } = this.t();
    const existing = await one<typeof messageReactions.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(messageReactions)
        .where(and(eq(messageReactions.messageId, messageId), eq(messageReactions.userId, userId), eq(messageReactions.emoji, emoji))),
    );
    if (existing) {
      await run(this.dialect, this.db.delete(messageReactions).where(eq(messageReactions.id, existing.id)));
    } else {
      await run(
        this.dialect,
        this.db.insert(messageReactions).values({
          id: createId("rxn"),
          messageId,
          userId,
          emoji,
          createdAt: new Date(),
        }),
      );
    }
    return this.listReactionSummaries([messageId], userId).then((map) => map.get(messageId) ?? []);
  }

  async saveMessage(input: { userId: string; organizationId: string; messageId: string }): Promise<SavedMessage> {
    const message = await this.getMessage(input.messageId);
    if (!message) throw new StoreError(404, "not_found", "Message not found.");
    const room = await this.getRoom(message.roomId);
    if (!room) throw new StoreError(404, "not_found", "Room not found.");
    const roomOrg = await this.roomOrganizationId(room);
    if (!roomOrg || roomOrg !== input.organizationId) {
      throw new StoreError(404, "not_found", "Message not found.");
    }
    if (room.kind === "dm" && !this.userParticipatesInDm(room, input.userId)) {
      throw new StoreError(404, "not_found", "Message not found.");
    }
    const { savedMessages } = this.t();
    const existing = await one<typeof savedMessages.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(savedMessages)
        .where(and(eq(savedMessages.userId, input.userId), eq(savedMessages.messageId, input.messageId))),
    );
    if (!existing) {
      await run(
        this.dialect,
        this.db.insert(savedMessages).values({
          id: createId("sav"),
          userId: input.userId,
          organizationId: input.organizationId,
          messageId: input.messageId,
          roomId: message.roomId,
          createdAt: new Date(),
        }),
      );
    }
    const listed = await this.listSavedMessages(input.userId, input.organizationId);
    const saved = listed.find((item) => item.messageId === input.messageId);
    if (!saved) throw new Error("Save failed");
    return saved;
  }

  async unsaveMessage(userId: string, messageId: string): Promise<void> {
    const { savedMessages } = this.t();
    await run(
      this.dialect,
      this.db.delete(savedMessages).where(and(eq(savedMessages.userId, userId), eq(savedMessages.messageId, messageId))),
    );
  }

  async listSavedMessages(userId: string, organizationId: string): Promise<SavedMessage[]> {
    const { savedMessages } = this.t();
    const rows = await many<typeof savedMessages.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(savedMessages)
        .where(and(eq(savedMessages.userId, userId), eq(savedMessages.organizationId, organizationId)))
        .orderBy(asc(savedMessages.createdAt)),
    );
    const items: SavedMessage[] = [];
    for (const row of [...rows].reverse()) {
      const message = await this.getMessage(row.messageId);
      const room = await this.getRoom(row.roomId);
      if (!message || !room) continue;
      if (room.kind === "dm" && !this.userParticipatesInDm(room, userId)) continue;
      const presented = room.kind === "dm" ? await this.presentDm(room, userId) : room;
      items.push({
        id: row.id,
        userId: row.userId,
        organizationId: row.organizationId,
        messageId: row.messageId,
        roomId: row.roomId,
        roomName: presented.title,
        roomKind: presented.kind,
        cardId: presented.cardId,
        projectId: presented.projectId,
        authorName: message.authorName,
        body: message.body,
        createdAt: message.createdAt,
        savedAt: iso(row.createdAt),
      });
    }
    return items;
  }

  async createAttachment(input: {
    id?: string;
    organizationId: string;
    roomId: string;
    messageId?: string | null;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    storagePath: string;
  }): Promise<MessageAttachment> {
    const { messageAttachments } = this.t();
    const id = input.id ?? createId("att");
    const createdAt = new Date();
    await run(
      this.dialect,
      this.db.insert(messageAttachments).values({
        id,
        organizationId: input.organizationId,
        roomId: input.roomId,
        messageId: input.messageId ?? null,
        filename: input.filename,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        storagePath: input.storagePath,
        createdAt,
      }),
    );
    const attachment = await this.getAttachment(id);
    if (!attachment) throw new Error("Attachment insert failed");
    return attachment;
  }

  async getAttachment(id: string): Promise<(MessageAttachment & { storagePath: string }) | null> {
    const { messageAttachments } = this.t();
    const row = await one<typeof messageAttachments.$inferSelect>(
      this.dialect,
      this.db.select().from(messageAttachments).where(eq(messageAttachments.id, id)),
    );
    return row ? { ...this.toAttachment(row), storagePath: row.storagePath } : null;
  }

  async attachFilesToMessage(messageId: string, roomId: string, organizationId: string, attachmentIds: string[]): Promise<void> {
    if (attachmentIds.length === 0) return;
    const { messageAttachments } = this.t();
    for (const attachmentId of attachmentIds) {
      const attachment = await this.getAttachment(attachmentId);
      if (!attachment) throw new StoreError(404, "not_found", "Attachment not found.");
      if (attachment.organizationId !== organizationId || attachment.roomId !== roomId) {
        throw new StoreError(404, "not_found", "Attachment not found.");
      }
      if (attachment.messageId && attachment.messageId !== messageId) {
        throw new StoreError(409, "conflict", "Attachment is already attached to another message.");
      }
      await run(
        this.dialect,
        this.db.update(messageAttachments).set({ messageId }).where(eq(messageAttachments.id, attachmentId)),
      );
    }
  }

  async listActiveRuns(organizationId: string, viewerUserId?: string): Promise<ActiveAgentRun[]> {
    const { agentRuns } = this.t();
    const rows = await many<typeof agentRuns.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(agentRuns)
        .where(inArray(agentRuns.status, ["running", "queued"]))
        .orderBy(asc(agentRuns.createdAt)),
    );
    const active: ActiveAgentRun[] = [];
    for (const row of rows) {
      const room = await this.getRoom(row.roomId);
      if (!room) continue;
      const roomOrg = await this.roomOrganizationId(room);
      if (!roomOrg || roomOrg !== organizationId) continue;
      if (room.kind === "dm") {
        if (!viewerUserId || !this.userParticipatesInDm(room, viewerUserId)) continue;
      }
      active.push(this.toActiveRun(row));
    }
    return active;
  }

  async listRoomActiveRuns(roomId: string): Promise<ActiveAgentRun[]> {
    const { agentRuns } = this.t();
    const rows = await many<typeof agentRuns.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(agentRuns)
        .where(and(eq(agentRuns.roomId, roomId), inArray(agentRuns.status, ["running", "queued"])))
        .orderBy(asc(agentRuns.createdAt)),
    );
    return rows.map((row) => this.toActiveRun(row));
  }

  async createAgentRun(input: {
    roomId: string;
    cardId: string | null;
    adapterId: string;
    prompt: string;
    status?: AgentRunStatus;
    handle?: string | null;
    name?: string | null;
    parentMessageId?: string | null;
  }): Promise<AgentRun> {
    const { agentRuns } = this.t();
    const now = new Date();
    const id = createId("run");
    const status = input.status ?? "running";
    await run(
      this.dialect,
      this.db.insert(agentRuns).values({
        id,
        roomId: input.roomId,
        cardId: input.cardId,
        adapterId: input.adapterId,
        status,
        prompt: input.prompt,
        output: "",
        stepCount: 0,
        tokenCount: 0,
        startedAt: status === "queued" ? null : now,
        finishedAt: null,
        createdAt: now,
        handle: input.handle ?? null,
        displayName: input.name ?? null,
        parentMessageId: input.parentMessageId ?? null,
      }),
    );
    const created = await this.getAgentRun(id);
    if (!created) throw new Error("Run insert failed");
    await this.touchRoomActivity(input.roomId, now);
    return created;
  }

  async markAgentRunRunning(id: string): Promise<AgentRun> {
    const { agentRuns } = this.t();
    await run(
      this.dialect,
      this.db
        .update(agentRuns)
        .set({
          status: "running",
          startedAt: new Date(),
          finishedAt: null,
        })
        .where(eq(agentRuns.id, id)),
    );
    const updated = await this.getAgentRun(id);
    if (!updated) throw new Error("Run update failed");
    await this.touchRoomActivity(updated.roomId);
    return updated;
  }

  async failInterruptedRuns(): Promise<number> {
    const { agentRuns } = this.t();
    const interrupted = await many<typeof agentRuns.$inferSelect>(
      this.dialect,
      this.db.select().from(agentRuns).where(inArray(agentRuns.status, ["running", "queued"])),
    );
    if (interrupted.length === 0) return 0;
    await run(
      this.dialect,
      this.db
        .update(agentRuns)
        .set({
          status: "failed",
          output: "Interrupted because the server restarted.",
          finishedAt: new Date(),
        })
        .where(inArray(agentRuns.status, ["running", "queued"])),
    );
    return interrupted.length;
  }

  async getActiveCardRun(cardId: string): Promise<ActiveAgentRun | null> {
    const card = await this.getCard(cardId);
    if (!card) return null;
    const { agentRuns } = this.t();
    const rows = await many<typeof agentRuns.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(agentRuns)
        .where(
          and(
            inArray(agentRuns.status, ["queued", "running"]),
            or(eq(agentRuns.cardId, cardId), eq(agentRuns.roomId, card.roomId)),
          ),
        )
        .orderBy(asc(agentRuns.createdAt)),
    );
    const row = rows[0];
    return row ? this.toActiveRun(row) : null;
  }

  async setCardReviewReady(cardId: string, reviewReady: boolean): Promise<Card> {
    const existing = await this.getCard(cardId);
    if (!existing) throw new StoreError(404, "not_found", "Card not found.");
    const { cards } = this.t();
    await run(
      this.dialect,
      this.db.update(cards).set({ reviewReady, updatedAt: new Date() }).where(eq(cards.id, cardId)),
    );
    const card = await this.getCard(cardId);
    if (!card) throw new Error("Card update failed");
    return card;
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
    await this.touchRoomActivity(updated.roomId);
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

  async listProviders(organizationId?: string): Promise<Array<ProviderConfig & { encryptedSecret: string | null }>> {
    const { providerConfigs } = this.t();
    const query = organizationId
      ? this.db.select().from(providerConfigs).where(eq(providerConfigs.organizationId, organizationId)).orderBy(asc(providerConfigs.kind))
      : this.db.select().from(providerConfigs).orderBy(asc(providerConfigs.kind));
    const rows = await many<typeof providerConfigs.$inferSelect>(this.dialect, query);
    return rows.map((row) => ({ ...this.toProvider(row, null), encryptedSecret: row.encryptedSecret }));
  }

  async getProviderByKind(kind: string, organizationId?: string): Promise<(ProviderConfig & { encryptedSecret: string | null }) | null> {
    const { providerConfigs } = this.t();
    const row = organizationId
      ? await one<typeof providerConfigs.$inferSelect>(
          this.dialect,
          this.db
            .select()
            .from(providerConfigs)
            .where(and(eq(providerConfigs.kind, kind), eq(providerConfigs.organizationId, organizationId))),
        )
      : await one<typeof providerConfigs.$inferSelect>(
          this.dialect,
          this.db.select().from(providerConfigs).where(eq(providerConfigs.kind, kind)),
        );
    if (!row) return null;
    return { ...this.toProvider(row, null), encryptedSecret: row.encryptedSecret };
  }

  async upsertProvider(
    input: UpsertProviderInput & { encryptedSecret?: string | null; secretPreview?: string | null },
    organizationId?: string | null,
  ): Promise<ProviderConfig> {
    const existing = await this.getProviderByKind(input.kind, organizationId ?? undefined);
    const now = new Date();
    const { providerConfigs } = this.t();
    if (!existing) {
      const id = createId("prv");
      await run(
        this.dialect,
        this.db.insert(providerConfigs).values({
          id,
          organizationId: organizationId ?? null,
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
          .where(eq(providerConfigs.id, existing.id)),
      );
    }
    const saved = await this.getProviderByKind(input.kind, organizationId ?? undefined);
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

  async listAgents(organizationId?: string): Promise<AgentProfile[]> {
    const { agents } = this.t();
    const query = organizationId
      ? this.db.select().from(agents).where(eq(agents.organizationId, organizationId)).orderBy(asc(agents.createdAt))
      : this.db.select().from(agents).orderBy(asc(agents.createdAt));
    const rows = await many<typeof agents.$inferSelect>(this.dialect, query);
    const profiles: AgentProfile[] = [];
    for (const row of rows) profiles.push(await this.toAgent(row));
    return profiles;
  }

  async getAgent(id: string): Promise<AgentProfile | null> {
    const { agents } = this.t();
    const row = await one<typeof agents.$inferSelect>(this.dialect, this.db.select().from(agents).where(eq(agents.id, id)));
    return row ? this.toAgent(row) : null;
  }

  async getAgentByHandle(handle: string, organizationId?: string): Promise<AgentProfile | null> {
    const { agents } = this.t();
    const row = organizationId
      ? await one<typeof agents.$inferSelect>(
          this.dialect,
          this.db
            .select()
            .from(agents)
            .where(and(eq(agents.handle, normalizeHandle(handle)), eq(agents.organizationId, organizationId))),
        )
      : await one<typeof agents.$inferSelect>(
          this.dialect,
          this.db.select().from(agents).where(eq(agents.handle, normalizeHandle(handle))),
        );
    return row ? this.toAgent(row) : null;
  }

  async createAgent(input: CreateAgentInput, organizationId?: string | null): Promise<AgentProfile> {
    const { agents } = this.t();
    const now = new Date();
    const id = createId("agt");
    try {
      await run(
        this.dialect,
        this.db.insert(agents).values({
          id,
          organizationId: organizationId ?? null,
          name: input.name,
          handle: normalizeHandle(input.handle),
          provider: input.provider,
          model: input.model ?? null,
          instructions: input.instructions ?? "",
          avatarUrl: null,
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
            avatarUrl: patch.avatarUrl === undefined ? existing.avatarUrl : patch.avatarUrl,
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
    const { agents, agentEnvVars, agentMemories, projectAgentRoles } = this.t();
    await run(this.dialect, this.db.delete(agentEnvVars).where(eq(agentEnvVars.agentId, id)));
    await run(this.dialect, this.db.delete(agentMemories).where(eq(agentMemories.agentId, id)));
    await run(this.dialect, this.db.delete(projectAgentRoles).where(eq(projectAgentRoles.agentId, id)));
    await run(this.dialect, this.db.delete(agents).where(eq(agents.id, id)));
  }

  async setAgentAvatar(id: string, avatarUrl: string | null): Promise<AgentProfile> {
    const existing = await this.getAgent(id);
    if (!existing) throw new StoreError(404, "not_found", "Agent not found.");
    const { agents } = this.t();
    await run(
      this.dialect,
      this.db.update(agents).set({ avatarUrl, updatedAt: new Date() }).where(eq(agents.id, id)),
    );
    const agent = await this.getAgent(id);
    if (!agent) throw new Error("Agent avatar update failed");
    return agent;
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

  async insertMemory(
    input: CreateMemoryInput & {
      agentId: string | null;
      embedding: number[];
      organizationId?: string | null;
      contributorType?: ContributorType | null;
      contributorId?: string | null;
      contributorName?: string | null;
    },
  ): Promise<AgentMemory> {
    const { agentMemories } = this.t();
    const now = new Date();
    const id = createId("mem");
    const tier = input.tier ?? (input.agentId ? "memory" : "collective");
    await run(
      this.dialect,
      this.db.insert(agentMemories).values({
        id,
        organizationId: input.organizationId ?? null,
        agentId: tier === "collective" ? null : input.agentId,
        projectId: input.projectId ?? null,
        scope: input.scope ?? (tier === "collective" ? "project" : "agent"),
        tier,
        text: input.text,
        tags: this.jsonValue(input.tags ?? []),
        metadata: this.jsonValue(input.metadata ?? {}),
        sourceRoomId: input.sourceRoomId ?? null,
        sourceCardId: input.sourceCardId ?? null,
        contributorType: input.contributorType ?? null,
        contributorId: input.contributorId ?? null,
        contributorName: input.contributorName ?? null,
        embedding: JSON.stringify(input.embedding),
        createdAt: now,
        updatedAt: now,
      }),
    );
    const memory = await this.getMemory(id);
    if (!memory) throw new Error("Memory insert failed");
    return memory;
  }

  async updateMemory(
    id: string,
    patch: UpdateMemoryInput & { embedding?: number[] },
  ): Promise<AgentMemory> {
    const existing = await this.getMemory(id);
    if (!existing) throw new StoreError(404, "not_found", "Memory not found.");
    const { agentMemories } = this.t();
    await run(
      this.dialect,
      this.db
        .update(agentMemories)
        .set({
          text: patch.text ?? existing.text,
          tags: this.jsonValue(patch.tags ?? existing.tags),
          metadata: this.jsonValue(patch.metadata ?? existing.metadata),
          tier: patch.tier ?? existing.tier,
          embedding: patch.embedding ? JSON.stringify(patch.embedding) : undefined,
          updatedAt: new Date(),
        })
        .where(eq(agentMemories.id, id)),
    );
    const memory = await this.getMemory(id);
    if (!memory) throw new Error("Memory update failed");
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

  async listMemoryRows(organizationId?: string): Promise<Array<AgentMemory & { embedding: number[] }>> {
    const { agentMemories } = this.t();
    const query = organizationId
      ? this.db.select().from(agentMemories).where(eq(agentMemories.organizationId, organizationId))
      : this.db.select().from(agentMemories);
    const rows = await many<typeof agentMemories.$inferSelect>(this.dialect, query);
    return rows.map((row) => ({ ...this.toMemory(row), embedding: asJson<number[]>(row.embedding, []) }));
  }

  async deleteMemory(id: string): Promise<void> {
    const existing = await this.getMemory(id);
    if (!existing) throw new StoreError(404, "not_found", "Memory not found.");
    const { agentMemories } = this.t();
    await run(this.dialect, this.db.delete(agentMemories).where(eq(agentMemories.id, id)));
  }

  async listProjectAgentRoles(projectId: string): Promise<ProjectAgentRole[]> {
    const { projectAgentRoles } = this.t();
    const rows = await many<typeof projectAgentRoles.$inferSelect>(
      this.dialect,
      this.db.select().from(projectAgentRoles).where(eq(projectAgentRoles.projectId, projectId)).orderBy(asc(projectAgentRoles.createdAt)),
    );
    const roles: ProjectAgentRole[] = [];
    for (const row of rows) {
      const mapped = await this.toProjectAgentRole(row);
      if (mapped) roles.push(mapped);
    }
    return roles;
  }

  async getProjectAgentRole(projectId: string, agentId: string): Promise<ProjectAgentRole | null> {
    const { projectAgentRoles } = this.t();
    const row = await one<typeof projectAgentRoles.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(projectAgentRoles)
        .where(and(eq(projectAgentRoles.projectId, projectId), eq(projectAgentRoles.agentId, agentId))),
    );
    return row ? this.toProjectAgentRole(row) : null;
  }

  async upsertProjectAgentRole(input: {
    organizationId: string;
    projectId: string;
    agentId: string;
    role: string;
    responsibilities?: string;
  }): Promise<ProjectAgentRole> {
    const agent = await this.getAgent(input.agentId);
    if (!agent) throw new StoreError(404, "not_found", "Agent not found.");
    const existing = await this.getProjectAgentRole(input.projectId, input.agentId);
    const { projectAgentRoles } = this.t();
    const now = new Date();
    if (existing) {
      await run(
        this.dialect,
        this.db
          .update(projectAgentRoles)
          .set({
            role: input.role,
            responsibilities: input.responsibilities ?? existing.responsibilities,
            updatedAt: now,
          })
          .where(eq(projectAgentRoles.id, existing.id)),
      );
      const updated = await this.getProjectAgentRole(input.projectId, input.agentId);
      if (!updated) throw new Error("Project agent role update failed");
      return updated;
    }
    const id = createId("rol");
    await run(
      this.dialect,
      this.db.insert(projectAgentRoles).values({
        id,
        organizationId: input.organizationId,
        projectId: input.projectId,
        agentId: input.agentId,
        role: input.role,
        responsibilities: input.responsibilities ?? "",
        createdAt: now,
        updatedAt: now,
      }),
    );
    const created = await this.getProjectAgentRole(input.projectId, input.agentId);
    if (!created) throw new Error("Project agent role insert failed");
    return created;
  }

  async deleteProjectAgentRole(projectId: string, agentId: string): Promise<void> {
    const existing = await this.getProjectAgentRole(projectId, agentId);
    if (!existing) throw new StoreError(404, "not_found", "Project agent role not found.");
    const { projectAgentRoles } = this.t();
    await run(
      this.dialect,
      this.db
        .delete(projectAgentRoles)
        .where(and(eq(projectAgentRoles.projectId, projectId), eq(projectAgentRoles.agentId, agentId))),
    );
  }

  async listCardAgentBadges(cardId: string, projectId: string): Promise<CardAgentBadge[]> {
    const badges = await this.listCardAgentBadgesForCards([cardId], projectId);
    return badges.get(cardId) ?? [];
  }

  private async listCardAgentBadgesForCards(cardIds: string[], projectId: string): Promise<Map<string, CardAgentBadge[]>> {
    const result = new Map<string, CardAgentBadge[]>();
    if (cardIds.length === 0) return result;
    const { agentRuns } = this.t();
    const rows = await many<typeof agentRuns.$inferSelect>(
      this.dialect,
      this.db.select().from(agentRuns).where(inArray(agentRuns.cardId, cardIds)).orderBy(asc(agentRuns.createdAt)),
    );
    const roles = await this.listProjectAgentRoles(projectId);
    const roleByHandle = new Map(roles.map((item) => [item.agentHandle, item]));
    const project = await this.getProject(projectId);
    const agents = await this.listAgents(project?.organizationId ?? undefined);
    const runsByCard = new Map<string, typeof rows>();
    for (const row of rows) {
      if (!row.cardId) continue;
      const list = runsByCard.get(row.cardId) ?? [];
      list.push(row);
      runsByCard.set(row.cardId, list);
    }
    const fallback = roles.map((role) => ({
      id: role.agentId,
      name: role.agentName,
      handle: role.agentHandle,
      avatarUrl: role.avatarUrl,
      role: role.role,
    }));
    for (const cardId of cardIds) {
      const seen = new Set<string>();
      const badges: CardAgentBadge[] = [];
      for (const row of runsByCard.get(cardId) ?? []) {
        const profile =
          agents.find((agent) => agent.provider === row.adapterId || agent.handle === handleForAdapter(row.adapterId)) ??
          agents.find((agent) => agent.id === row.adapterId);
        const handle = profile?.handle ?? handleForAdapter(row.adapterId);
        if (seen.has(handle)) continue;
        seen.add(handle);
        const assigned = roleByHandle.get(handle);
        badges.push({
          id: profile?.id ?? handle,
          name: profile?.name ?? nameForAdapter(row.adapterId),
          handle,
          avatarUrl: profile?.avatarUrl ?? assigned?.avatarUrl ?? null,
          role: assigned?.role ?? null,
        });
      }
      result.set(cardId, badges.length === 0 ? fallback : badges);
    }
    return result;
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

  async getSettings(organizationId = ""): Promise<AppSettings> {
    const { appSettings } = this.t();
    const rows = await many<typeof appSettings.$inferSelect>(
      this.dialect,
      this.db.select().from(appSettings).where(eq(appSettings.organizationId, organizationId)),
    );
    const map = new Map(rows.map((row) => [row.key, row.value]));
    return {
      controlPlaneUrl: map.get("controlPlaneUrl") ?? "http://127.0.0.1:8787",
      embeddingProvider: (map.get("embeddingProvider") as AppSettings["embeddingProvider"]) ?? "hash",
      embeddingModel: map.get("embeddingModel") ?? null,
      ollamaBaseUrl: map.get("ollamaBaseUrl") ?? null,
      secretWarning: null,
    };
  }

  async updateSettings(patch: UpdateSettingsInput, organizationId = ""): Promise<AppSettings> {
    const current = await this.getSettings(organizationId);
    const next = { ...current, ...patch };
    await this.setSetting("controlPlaneUrl", next.controlPlaneUrl, organizationId);
    await this.setSetting("embeddingProvider", next.embeddingProvider, organizationId);
    if (next.embeddingModel) await this.setSetting("embeddingModel", next.embeddingModel, organizationId);
    if (next.ollamaBaseUrl) await this.setSetting("ollamaBaseUrl", next.ollamaBaseUrl, organizationId);
    return this.getSettings(organizationId);
  }

  private async setSetting(key: string, value: string, organizationId = ""): Promise<void> {
    const { appSettings } = this.t();
    const existing = await one<typeof appSettings.$inferSelect>(
      this.dialect,
      this.db.select().from(appSettings).where(and(eq(appSettings.organizationId, organizationId), eq(appSettings.key, key))),
    );
    const now = new Date();
    if (existing) {
      await run(
        this.dialect,
        this.db
          .update(appSettings)
          .set({ value, updatedAt: now })
          .where(and(eq(appSettings.organizationId, organizationId), eq(appSettings.key, key))),
      );
      return;
    }
    await run(this.dialect, this.db.insert(appSettings).values({ organizationId, key, value, updatedAt: now }));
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

  async updateUser(id: string, patch: { displayName?: string; handle?: string }): Promise<UserAccount> {
    const existing = await this.getUser(id);
    if (!existing) throw new StoreError(404, "not_found", "Account not found.");
    const { users } = this.t();
    const nextHandle = patch.handle?.trim().toLowerCase();
    try {
      await run(
        this.dialect,
        this.db
          .update(users)
          .set({
            displayName: patch.displayName?.trim() || existing.displayName,
            handle: nextHandle || existing.handle,
            updatedAt: new Date(),
          })
          .where(eq(users.id, id)),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new StoreError(409, "conflict", "An account with that handle already exists.");
      throw error;
    }
    const updated = await this.getUser(id);
    if (!updated) throw new Error("User update failed");
    return updated;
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

  async createSession(input: {
    userId: string;
    tokenHash: string;
    kind: "cookie" | "bearer";
    expiresAt: Date;
    organizationId?: string | null;
  }): Promise<string> {
    const { sessions } = this.t();
    const id = createId("ses");
    await run(
      this.dialect,
      this.db.insert(sessions).values({
        id,
        userId: input.userId,
        tokenHash: input.tokenHash,
        kind: input.kind,
        organizationId: input.organizationId ?? null,
        expiresAt: input.expiresAt,
        createdAt: new Date(),
      }),
    );
    return id;
  }

  async getSessionByTokenHash(
    tokenHash: string,
  ): Promise<{ id: string; userId: string; kind: string; organizationId: string | null; expiresAt: Date } | null> {
    const { sessions } = this.t();
    const row = await one<typeof sessions.$inferSelect>(
      this.dialect,
      this.db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)),
    );
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      kind: row.kind,
      organizationId: row.organizationId ?? null,
      expiresAt: row.expiresAt instanceof Date ? row.expiresAt : new Date(row.expiresAt),
    };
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

  async getUserProjectPath(userId: string, projectId: string): Promise<string | null> {
    const { userProjectPaths } = this.t();
    const row = await one<typeof userProjectPaths.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(userProjectPaths)
        .where(and(eq(userProjectPaths.userId, userId), eq(userProjectPaths.projectId, projectId))),
    );
    return row?.localPath ?? null;
  }

  async setUserProjectPath(userId: string, projectId: string, localPath: string | null): Promise<void> {
    const { userProjectPaths } = this.t();
    const existing = await one<typeof userProjectPaths.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(userProjectPaths)
        .where(and(eq(userProjectPaths.userId, userId), eq(userProjectPaths.projectId, projectId))),
    );
    const trimmed = localPath?.trim() || null;
    if (!trimmed) {
      if (existing) {
        await run(this.dialect, this.db.delete(userProjectPaths).where(eq(userProjectPaths.id, existing.id)));
      }
      return;
    }
    const now = new Date();
    if (existing) {
      await run(
        this.dialect,
        this.db.update(userProjectPaths).set({ localPath: trimmed, updatedAt: now }).where(eq(userProjectPaths.id, existing.id)),
      );
      return;
    }
    await run(
      this.dialect,
      this.db.insert(userProjectPaths).values({
        id: createId("upp"),
        userId,
        projectId,
        localPath: trimmed,
        createdAt: now,
        updatedAt: now,
      }),
    );
  }

  async getUserRoomPath(userId: string, roomId: string): Promise<string | null> {
    const { userRoomPaths } = this.t();
    const row = await one<typeof userRoomPaths.$inferSelect>(
      this.dialect,
      this.db.select().from(userRoomPaths).where(and(eq(userRoomPaths.userId, userId), eq(userRoomPaths.roomId, roomId))),
    );
    return row?.localPath ?? null;
  }

  async setUserRoomPath(userId: string, roomId: string, localPath: string | null): Promise<void> {
    const { userRoomPaths } = this.t();
    const existing = await one<typeof userRoomPaths.$inferSelect>(
      this.dialect,
      this.db.select().from(userRoomPaths).where(and(eq(userRoomPaths.userId, userId), eq(userRoomPaths.roomId, roomId))),
    );
    const trimmed = localPath?.trim() || null;
    if (!trimmed) {
      if (existing) {
        await run(this.dialect, this.db.delete(userRoomPaths).where(eq(userRoomPaths.id, existing.id)));
      }
      return;
    }
    const now = new Date();
    if (existing) {
      await run(
        this.dialect,
        this.db.update(userRoomPaths).set({ localPath: trimmed, updatedAt: now }).where(eq(userRoomPaths.id, existing.id)),
      );
      return;
    }
    await run(
      this.dialect,
      this.db.insert(userRoomPaths).values({
        id: createId("urp"),
        userId,
        roomId,
        localPath: trimmed,
        createdAt: now,
        updatedAt: now,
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
    branchName?: string | null;
    diffFingerprint?: string | null;
  }): Promise<ApprovalRequest> {
    const pending = await this.getPendingApproval(input.cardId);
    if (pending) {
      if (input.branchName || input.diffFingerprint || input.detail) {
        return this.bindPendingApproval(pending.id, {
          branchName: input.branchName ?? pending.branchName,
          diffFingerprint: input.diffFingerprint ?? pending.diffFingerprint,
          detail: input.detail ?? pending.detail,
          agentRunId: input.agentRunId ?? pending.agentRunId,
        });
      }
      return pending;
    }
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
        branchName: input.branchName ?? null,
        diffFingerprint: input.diffFingerprint ?? null,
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

  async bindPendingApproval(
    id: string,
    input: { branchName?: string | null; diffFingerprint?: string | null; detail?: string; agentRunId?: string | null },
  ): Promise<ApprovalRequest> {
    const existing = await this.getApproval(id);
    if (!existing) throw new StoreError(404, "not_found", "Approval request not found.");
    if (existing.status !== "pending") throw new StoreError(409, "conflict", "This approval request is already decided.");
    const { approvalRequests } = this.t();
    await run(
      this.dialect,
      this.db
        .update(approvalRequests)
        .set({
          branchName: input.branchName ?? existing.branchName,
          diffFingerprint: input.diffFingerprint ?? existing.diffFingerprint,
          detail: input.detail ?? existing.detail,
          agentRunId: input.agentRunId ?? existing.agentRunId,
          updatedAt: new Date(),
        })
        .where(eq(approvalRequests.id, id)),
    );
    const updated = await this.getApproval(id);
    if (!updated) throw new Error("Approval update failed");
    return updated;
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

  async supersedePendingApproval(cardId: string, detail: string): Promise<void> {
    const pending = await this.getPendingApproval(cardId);
    if (!pending) return;
    await this.decideApproval(pending.id, "rejected", "viocode", detail);
  }

  async ensureDefaultWorkflow(projectId: string): Promise<void> {
    const { boardColumns } = this.t();
    const existing = await many<typeof boardColumns.$inferSelect>(
      this.dialect,
      this.db.select().from(boardColumns).where(eq(boardColumns.projectId, projectId)),
    );
    if (existing.length > 0) return;
    const now = new Date();
    for (const [index, column] of DEFAULT_BOARD_COLUMNS.entries()) {
      await run(
        this.dialect,
        this.db.insert(boardColumns).values({
          id: createId("bcl"),
          projectId,
          key: column.key,
          label: column.label,
          position: index,
          color: column.color,
          createdAt: now,
        }),
      );
    }
  }

  async listWorkflow(projectId: string): Promise<WorkflowColumn[]> {
    if (await this.getProject(projectId)) await this.ensureDefaultWorkflow(projectId);
    const { boardColumns } = this.t();
    const rows = await many<typeof boardColumns.$inferSelect>(
      this.dialect,
      this.db.select().from(boardColumns).where(eq(boardColumns.projectId, projectId)).orderBy(asc(boardColumns.position)),
    );
    return rows.map((row) => this.toWorkflow(row));
  }

  async requireColumnKey(projectId: string, key: string): Promise<string> {
    const columns = await this.listWorkflow(projectId);
    if (columns.some((column) => column.key === key)) return key;
    throw new StoreError(400, "invalid", "Unknown board status.");
  }

  async saveWorkflow(projectId: string, input: UpdateWorkflowInput): Promise<WorkflowColumn[]> {
    if (!(await this.getProject(projectId))) throw new StoreError(404, "not_found", "Project not found.");
    const keys = input.columns.map((column) => column.key);
    if (new Set(keys).size !== keys.length) throw new StoreError(400, "invalid", "Column keys must be unique.");
    const existing = await this.listWorkflow(projectId);
    const remaining = new Set(keys);
    const fallback = keys[0];
    if (!fallback) throw new StoreError(400, "invalid", "A board needs at least one column.");
    const { boardColumns, cards } = this.t();
    const now = new Date();
    for (const column of existing) {
      if (!remaining.has(column.key)) {
        await run(
          this.dialect,
          this.db.update(cards).set({ status: fallback, updatedAt: now }).where(and(eq(cards.projectId, projectId), eq(cards.status, column.key))),
        );
        await run(this.dialect, this.db.delete(boardColumns).where(eq(boardColumns.id, column.id)));
      }
    }
    for (const [index, column] of input.columns.entries()) {
      const current = existing.find((item) => item.key === column.key || (column.id && item.id === column.id));
      if (current) {
        await run(
          this.dialect,
          this.db
            .update(boardColumns)
            .set({
              key: column.key,
              label: column.label,
              position: index,
              color: column.color === undefined ? current.color : column.color,
            })
            .where(eq(boardColumns.id, current.id)),
        );
        if (current.key !== column.key) {
          await run(
            this.dialect,
            this.db.update(cards).set({ status: column.key, updatedAt: now }).where(and(eq(cards.projectId, projectId), eq(cards.status, current.key))),
          );
        }
      } else {
        await run(
          this.dialect,
          this.db.insert(boardColumns).values({
            id: column.id ?? createId("bcl"),
            projectId,
            key: column.key,
            label: column.label,
            position: index,
            color: column.color ?? null,
            createdAt: now,
          }),
        );
      }
    }
    return this.listWorkflow(projectId);
  }

  async listOrganizationsForUser(userId: string): Promise<Organization[]> {
    const { organizationMembers, organizations } = this.t();
    const memberships = await many<typeof organizationMembers.$inferSelect>(
      this.dialect,
      this.db.select().from(organizationMembers).where(eq(organizationMembers.userId, userId)),
    );
    const result: Organization[] = [];
    for (const membership of memberships) {
      const org = await this.getOrganization(membership.organizationId);
      if (!org) continue;
      const members = await this.listOrganizationMemberRows(org.id);
      const role = asOrgRole(membership.role);
      result.push({
        ...org,
        memberCount: members.length,
        role,
        inviteCode: role === "owner" || role === "admin" ? org.inviteCode : null,
      });
    }
    return result.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  async getOrganization(id: string): Promise<Omit<Organization, "memberCount" | "role"> | null> {
    const { organizations } = this.t();
    const row = await one<typeof organizations.$inferSelect>(
      this.dialect,
      this.db.select().from(organizations).where(eq(organizations.id, id)),
    );
    return row ? this.toOrganization(row) : null;
  }

  async getOrganizationByName(name: string): Promise<Omit<Organization, "memberCount" | "role"> | null> {
    const { organizations } = this.t();
    const rows = await many<typeof organizations.$inferSelect>(this.dialect, this.db.select().from(organizations));
    const wanted = name.trim().toLowerCase();
    const row = rows.find((item) => item.name.trim().toLowerCase() === wanted && item.kind === "organization");
    return row ? this.toOrganization(row) : null;
  }

  async getOrganizationMember(organizationId: string, userId: string): Promise<{ id: string; role: OrganizationRole } | null> {
    const { organizationMembers } = this.t();
    const row = await one<typeof organizationMembers.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(organizationMembers)
        .where(and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.userId, userId))),
    );
    if (!row) return null;
    return { id: row.id, role: asOrgRole(row.role) };
  }

  async listOrganizationMemberRows(
    organizationId: string,
  ): Promise<Array<{ id: string; organizationId: string; userId: string; role: string; createdAt: Date }>> {
    const { organizationMembers } = this.t();
    return many(this.dialect, this.db.select().from(organizationMembers).where(eq(organizationMembers.organizationId, organizationId)));
  }

  async listOrganizationMembers(organizationId: string): Promise<OrganizationMember[]> {
    const rows = await this.listOrganizationMemberRows(organizationId);
    const members: OrganizationMember[] = [];
    for (const row of rows) {
      const user = await this.getUser(row.userId);
      members.push({
        id: row.id,
        organizationId: row.organizationId,
        userId: row.userId,
        role: asOrgRole(row.role),
        displayName: user?.displayName ?? "Unknown",
        handle: user?.handle ?? "unknown",
        email: user?.email ?? "",
        createdAt: iso(row.createdAt),
      });
    }
    return members;
  }

  async createOrganization(input: {
    name: string;
    kind: OrganizationKind;
    createdByUserId: string;
    slug?: string;
  }): Promise<Omit<Organization, "memberCount" | "role">> {
    const { organizations, organizationMembers } = this.t();
    const now = new Date();
    const id = createId("org");
    let slug = input.slug ?? slugify(input.name);
    const existing = await many<typeof organizations.$inferSelect>(this.dialect, this.db.select().from(organizations));
    if (existing.some((row) => row.slug === slug)) slug = `${slug}-${id.slice(-6)}`;
    try {
      await run(
        this.dialect,
        this.db.insert(organizations).values({
          id,
          name: input.name,
          slug,
          kind: input.kind,
          inviteCode: createInviteCode(),
          createdByUserId: input.createdByUserId,
          createdAt: now,
          updatedAt: now,
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new StoreError(409, "conflict", "An organization with that slug already exists.");
      throw error;
    }
    await run(
      this.dialect,
      this.db.insert(organizationMembers).values({
        id: createId("omb"),
        organizationId: id,
        userId: input.createdByUserId,
        role: "owner",
        createdAt: now,
      }),
    );
    const created = await this.getOrganization(id);
    if (!created) throw new Error("Organization insert failed");
    return created;
  }

  async countOrganizationAdmins(organizationId: string): Promise<number> {
    const rows = await this.listOrganizationMemberRows(organizationId);
    return rows.filter((row) => row.role === "owner" || row.role === "admin").length;
  }

  async setOrganizationMemberRole(organizationId: string, userId: string, role: OrganizationRole): Promise<void> {
    const existing = await this.getOrganizationMember(organizationId, userId);
    if (!existing) throw new StoreError(404, "not_found", "Member not found.");
    const { organizationMembers } = this.t();
    await run(
      this.dialect,
      this.db
        .update(organizationMembers)
        .set({ role })
        .where(and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.userId, userId))),
    );
  }

  async removeOrganizationMember(organizationId: string, userId: string): Promise<void> {
    const existing = await this.getOrganizationMember(organizationId, userId);
    if (!existing) throw new StoreError(404, "not_found", "Member not found.");
    const { organizationMembers } = this.t();
    await run(
      this.dialect,
      this.db
        .delete(organizationMembers)
        .where(and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.userId, userId))),
    );
  }

  async addOrganizationMember(organizationId: string, userId: string, role: OrganizationRole = "member"): Promise<void> {
    const existing = await this.getOrganizationMember(organizationId, userId);
    if (existing) {
      if (existing.role !== role) {
        const { organizationMembers } = this.t();
        await run(
          this.dialect,
          this.db
            .update(organizationMembers)
            .set({ role })
            .where(and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.userId, userId))),
        );
      }
      return;
    }
    const { organizationMembers } = this.t();
    await run(
      this.dialect,
      this.db.insert(organizationMembers).values({
        id: createId("omb"),
        organizationId,
        userId,
        role,
        createdAt: new Date(),
      }),
    );
  }

  async regenerateInviteCode(organizationId: string): Promise<string> {
    const existing = await this.getOrganization(organizationId);
    if (!existing) throw new StoreError(404, "not_found", "Organization not found.");
    const inviteCode = createInviteCode();
    const { organizations } = this.t();
    await run(
      this.dialect,
      this.db.update(organizations).set({ inviteCode, updatedAt: new Date() }).where(eq(organizations.id, organizationId)),
    );
    return inviteCode;
  }

  async setActiveOrganization(userId: string, organizationId: string): Promise<void> {
    const { users } = this.t();
    await run(
      this.dialect,
      this.db.update(users).set({ activeOrganizationId: organizationId, updatedAt: new Date() }).where(eq(users.id, userId)),
    );
  }

  async ensurePersonalOrganization(user: UserAccount): Promise<Omit<Organization, "memberCount" | "role">> {
    const memberships = await this.listOrganizationsForUser(user.id);
    const personal = memberships.find((org) => org.kind === "personal" && org.createdByUserId === user.id);
    if (personal) {
      if (!user.activeOrganizationId) await this.setActiveOrganization(user.id, personal.id);
      return personal;
    }
    const created = await this.createOrganization({
      name: user.id === "local" ? "Personal" : `${user.displayName}'s workspace`,
      kind: "personal",
      createdByUserId: user.id,
      slug: user.id === "local" ? "personal-local" : `personal-${user.handle}`,
    });
    if (!user.activeOrganizationId) await this.setActiveOrganization(user.id, created.id);
    return created;
  }

  async backfillOrganization(organizationId: string): Promise<void> {
    const { projects, agents, providerConfigs, agentMemories, appSettings } = this.t();
    await run(this.dialect, this.db.update(projects).set({ organizationId }).where(isNull(projects.organizationId)));
    await run(this.dialect, this.db.update(agents).set({ organizationId }).where(isNull(agents.organizationId)));
    await run(this.dialect, this.db.update(providerConfigs).set({ organizationId }).where(isNull(providerConfigs.organizationId)));
    await run(this.dialect, this.db.update(agentMemories).set({ organizationId }).where(isNull(agentMemories.organizationId)));
    const settings = await many<typeof appSettings.$inferSelect>(
      this.dialect,
      this.db.select().from(appSettings).where(eq(appSettings.organizationId, "")),
    );
    for (const row of settings) {
      await run(
        this.dialect,
        this.db
          .update(appSettings)
          .set({ organizationId })
          .where(and(eq(appSettings.organizationId, ""), eq(appSettings.key, row.key))),
      );
    }
    for (const project of await this.listProjects(organizationId)) {
      await this.ensureDefaultWorkflow(project.id);
    }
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
      groupId: row.groupId ?? null,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toProjectGroup(row: Tables["projectGroups"]["$inferSelect"]): ProjectGroup {
    return {
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      position: row.position,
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
      spec: row.spec ?? "",
      plan: row.plan ?? "",
      status: asStatus(row.status),
      externalKey: row.externalKey,
      branchName: row.branchName,
      worktreePath: row.worktreePath,
      pullRequestUrl: row.pullRequestUrl,
      pullRequestNumber: row.pullRequestNumber,
      pullRequestStatus: row.pullRequestStatus ?? null,
      externalTracker: row.externalTracker === "jira" || row.externalTracker === "native" ? row.externalTracker : null,
      externalUrl: row.externalUrl ?? null,
      reviewReady: Boolean(row.reviewReady),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
      lastActivityAt: iso(row.lastActivityAt ?? row.updatedAt),
    };
  }

  private toRoom(row: Tables["rooms"]["$inferSelect"]): Room {
    const peerKind = row.dmPeerKind === "user" || row.dmPeerKind === "agent" ? row.dmPeerKind : null;
    return {
      id: row.id,
      organizationId: row.organizationId ?? null,
      projectId: row.projectId ?? null,
      kind: asKind(row.kind),
      title: row.title,
      cardId: row.cardId,
      participantIds: asJson<string[]>(row.participantIds, []),
      workingDir: row.workingDir ?? null,
      dmUserId: row.dmUserId ?? null,
      dmPeerKind: peerKind,
      dmPeerId: row.dmPeerId ?? null,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
      lastActivityAt: iso(row.lastActivityAt ?? row.updatedAt),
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
      parentMessageId: row.parentMessageId ?? null,
      replyCount: 0,
      reactions: [],
      saved: false,
      attachments: [],
      createdAt: iso(row.createdAt),
    };
  }

  private toAttachment(row: Tables["messageAttachments"]["$inferSelect"]): MessageAttachment {
    return {
      id: row.id,
      organizationId: row.organizationId,
      roomId: row.roomId,
      messageId: row.messageId ?? null,
      filename: row.filename,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      url: `/api/uploads/${row.id}`,
      createdAt: iso(row.createdAt),
    };
  }

  private async hydrateMessages(rows: Array<Tables["messages"]["$inferSelect"]>, userId?: string): Promise<Message[]> {
    const messages = rows.map((row) => this.toMessage(row));
    if (messages.length === 0) return messages;
    const ids = messages.map((message) => message.id);
    const replyCounts = await this.replyCounts(ids);
    const reactions = await this.listReactionSummaries(ids, userId);
    const saved = userId ? await this.savedMessageIds(userId, ids) : new Set<string>();
    const attachments = await this.attachmentsForMessages(ids);
    return messages.map((message) => ({
      ...message,
      replyCount: replyCounts.get(message.id) ?? 0,
      reactions: reactions.get(message.id) ?? [],
      saved: saved.has(message.id),
      attachments: attachments.get(message.id) ?? [],
    }));
  }

  private async replyCounts(parentIds: string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (parentIds.length === 0) return counts;
    const { messages } = this.t();
    const rows = await many<typeof messages.$inferSelect>(
      this.dialect,
      this.db.select().from(messages).where(inArray(messages.parentMessageId, parentIds)),
    );
    for (const row of rows) {
      if (!row.parentMessageId) continue;
      counts.set(row.parentMessageId, (counts.get(row.parentMessageId) ?? 0) + 1);
    }
    return counts;
  }

  private async listReactionSummaries(messageIds: string[], userId?: string): Promise<Map<string, MessageReactionSummary[]>> {
    const map = new Map<string, MessageReactionSummary[]>();
    if (messageIds.length === 0) return map;
    const { messageReactions } = this.t();
    const rows = await many<typeof messageReactions.$inferSelect>(
      this.dialect,
      this.db.select().from(messageReactions).where(inArray(messageReactions.messageId, messageIds)),
    );
    const grouped = new Map<string, Map<string, { count: number; reacted: boolean }>>();
    for (const row of rows) {
      let byEmoji = grouped.get(row.messageId);
      if (!byEmoji) {
        byEmoji = new Map();
        grouped.set(row.messageId, byEmoji);
      }
      const current = byEmoji.get(row.emoji) ?? { count: 0, reacted: false };
      current.count += 1;
      if (userId && row.userId === userId) current.reacted = true;
      byEmoji.set(row.emoji, current);
    }
    for (const [messageId, byEmoji] of grouped) {
      map.set(
        messageId,
        [...byEmoji.entries()].map(([emoji, value]) => ({ emoji, count: value.count, reacted: value.reacted })),
      );
    }
    return map;
  }

  private async savedMessageIds(userId: string, messageIds: string[]): Promise<Set<string>> {
    const saved = new Set<string>();
    if (messageIds.length === 0) return saved;
    const { savedMessages } = this.t();
    const rows = await many<typeof savedMessages.$inferSelect>(
      this.dialect,
      this.db
        .select()
        .from(savedMessages)
        .where(and(eq(savedMessages.userId, userId), inArray(savedMessages.messageId, messageIds))),
    );
    for (const row of rows) saved.add(row.messageId);
    return saved;
  }

  private async attachmentsForMessages(messageIds: string[]): Promise<Map<string, MessageAttachment[]>> {
    const map = new Map<string, MessageAttachment[]>();
    if (messageIds.length === 0) return map;
    const { messageAttachments } = this.t();
    const rows = await many<typeof messageAttachments.$inferSelect>(
      this.dialect,
      this.db.select().from(messageAttachments).where(inArray(messageAttachments.messageId, messageIds)),
    );
    for (const row of rows) {
      if (!row.messageId) continue;
      const list = map.get(row.messageId) ?? [];
      list.push(this.toAttachment(row));
      map.set(row.messageId, list);
    }
    return map;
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

  private toActiveRun(row: Tables["agentRuns"]["$inferSelect"]): ActiveAgentRun {
    return {
      id: row.id,
      roomId: row.roomId,
      adapterId: row.adapterId,
      handle: row.handle?.trim() || handleForAdapter(row.adapterId),
      name: row.displayName?.trim() || nameForAdapter(row.adapterId),
      status: asRunStatus(row.status),
      startedAt: isoOrNull(row.startedAt),
      parentMessageId: row.parentMessageId ?? null,
      progress: null,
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
      organizationId: row.organizationId ?? null,
      name: row.name,
      handle: row.handle,
      provider: row.provider,
      model: row.model,
      instructions: row.instructions,
      avatarUrl: row.avatarUrl ?? null,
      envVars: envVars.map(({ encryptedValue: _encrypted, ...rest }) => rest),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private async toProjectAgentRole(row: Tables["projectAgentRoles"]["$inferSelect"]): Promise<ProjectAgentRole | null> {
    const agent = await this.getAgent(row.agentId);
    if (!agent) return null;
    return {
      id: row.id,
      organizationId: row.organizationId,
      projectId: row.projectId,
      agentId: row.agentId,
      role: row.role,
      responsibilities: row.responsibilities,
      agentName: agent.name,
      agentHandle: agent.handle,
      avatarUrl: agent.avatarUrl,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toMemory(row: Tables["agentMemories"]["$inferSelect"]): AgentMemory {
    return {
      id: row.id,
      organizationId: row.organizationId ?? null,
      agentId: row.agentId,
      projectId: row.projectId,
      scope: asScope(row.scope),
      tier: asTier(row.tier),
      text: row.text,
      tags: asJson<string[]>(row.tags, []),
      metadata: asJson<Record<string, unknown>>(row.metadata, {}),
      sourceRoomId: row.sourceRoomId,
      sourceCardId: row.sourceCardId,
      contributorType: asContributorType(row.contributorType),
      contributorId: row.contributorId ?? null,
      contributorName: row.contributorName ?? null,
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
      activeOrganizationId: row.activeOrganizationId ?? null,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toOrganization(row: Tables["organizations"]["$inferSelect"]): Omit<Organization, "memberCount" | "role"> {
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      kind: asOrgKind(row.kind),
      inviteCode: row.inviteCode,
      createdByUserId: row.createdByUserId,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }

  private toWorkflow(row: Tables["boardColumns"]["$inferSelect"]): WorkflowColumn {
    return {
      id: row.id,
      projectId: row.projectId,
      key: row.key,
      label: row.label,
      position: row.position,
      color: row.color ?? null,
      createdAt: iso(row.createdAt),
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
      branchName: row.branchName ?? null,
      diffFingerprint: row.diffFingerprint ?? null,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
    };
  }
}

function handleForAdapter(adapterId: string): string {
  if (adapterId === "mock") return "mock";
  if (adapterId === "cli-claude" || adapterId === "api-claude") return "claude";
  if (adapterId === "cli-codex" || adapterId === "api-codex") return "codex";
  if (adapterId === "api-openai") return "openai";
  if (adapterId === "cli-opencode") return "opencode";
  return adapterId;
}

function nameForAdapter(adapterId: string): string {
  if (adapterId === "mock") return "Mock";
  if (adapterId === "cli-claude") return "Claude Code";
  if (adapterId === "api-claude") return "Claude API";
  if (adapterId === "cli-codex") return "Codex";
  if (adapterId === "api-codex" || adapterId === "api-openai") return "OpenAI";
  if (adapterId === "cli-opencode") return "OpenCode";
  return adapterId;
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
