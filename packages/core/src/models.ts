export const CARD_STATUSES = ["backlog", "in_progress", "review", "done"] as const;
export type CardStatus = (typeof CARD_STATUSES)[number];

export const CARD_STATUS_LABELS: Record<CardStatus, string> = {
  backlog: "Backlog",
  in_progress: "In Progress",
  review: "Review",
  done: "Done",
};

export const ROOM_KINDS = ["card", "channel", "dm"] as const;
export type RoomKind = (typeof ROOM_KINDS)[number];

export const GIT_PROVIDERS = ["github", "bitbucket-cloud", "bitbucket-server"] as const;
export type GitProviderId = (typeof GIT_PROVIDERS)[number];

export const ISSUE_TRACKERS = ["native", "jira"] as const;
export type IssueTrackerId = (typeof ISSUE_TRACKERS)[number];

export const AGENT_RUN_STATUSES = [
  "queued",
  "running",
  "awaiting_approval",
  "succeeded",
  "failed",
  "cancelled",
] as const;
export type AgentRunStatus = (typeof AGENT_RUN_STATUSES)[number];

export const GUARDED_ACTIONS = ["commit", "push", "open_pull_request", "merge"] as const;
export type GuardedAction = (typeof GUARDED_ACTIONS)[number];

export interface Project {
  id: string;
  organizationId: string | null;
  name: string;
  slug: string;
  description: string;
  repoRoot: string | null;
  gitProvider: GitProviderId | null;
  gitRemote: string | null;
  issueTracker: IssueTrackerId;
  createdAt: string;
  updatedAt: string;
}

export interface Card {
  id: string;
  projectId: string;
  roomId: string;
  title: string;
  body: string;
  status: CardStatus;
  externalKey: string | null;
  branchName: string;
  worktreePath: string;
  pullRequestUrl: string | null;
  pullRequestNumber: number | null;
  pullRequestStatus: string | null;
  externalTracker: IssueTrackerId | null;
  externalUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Room {
  id: string;
  projectId: string;
  kind: RoomKind;
  title: string;
  cardId: string | null;
  participantIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface MentionRef {
  handle: string;
  kind: "agent" | "human";
  adapterId: string | null;
}

export interface Message {
  id: string;
  roomId: string;
  authorType: "human" | "agent" | "system";
  authorId: string;
  authorName: string;
  body: string;
  mentions: MentionRef[];
  agentRunId: string | null;
  createdAt: string;
}

export interface AgentRun {
  id: string;
  roomId: string;
  cardId: string | null;
  adapterId: string;
  status: AgentRunStatus;
  prompt: string;
  output: string;
  stepCount: number;
  tokenCount: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface GuardrailEvent {
  id: string;
  agentRunId: string;
  cardId: string | null;
  kind: string;
  decision: "allow" | "deny" | "hold";
  subject: string;
  detail: string;
  createdAt: string;
}

export interface BoardColumn {
  id: CardStatus;
  title: string;
  cards: Card[];
}

export interface Board {
  project: Project;
  columns: BoardColumn[];
}

export const PROVIDER_KINDS = [
  "cli-claude",
  "cli-codex",
  "cli-opencode",
  "api-anthropic",
  "api-openai",
  "api-openrouter",
] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  label: string;
  enabled: boolean;
  baseUrl: string | null;
  model: string | null;
  secretPreview: string | null;
  hasSecret: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AgentEnvVar {
  id: string;
  agentId: string;
  key: string;
  valuePreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentProfile {
  id: string;
  name: string;
  handle: string;
  provider: string;
  model: string | null;
  instructions: string;
  envVars: AgentEnvVar[];
  createdAt: string;
  updatedAt: string;
}

export const MEMORY_SCOPES = ["agent", "project"] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

export interface AgentMemory {
  id: string;
  agentId: string | null;
  projectId: string | null;
  scope: MemoryScope;
  text: string;
  tags: string[];
  metadata: Record<string, unknown>;
  sourceRoomId: string | null;
  sourceCardId: string | null;
  score?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewComment {
  id: string;
  cardId: string;
  roomId: string;
  filePath: string;
  line: number;
  side: "old" | "new";
  body: string;
  authorName: string;
  authorId: string | null;
  messageId: string | null;
  externalId: string | null;
  createdAt: string;
}

export interface AppSettings {
  controlPlaneUrl: string;
  embeddingProvider: "hash" | "openai" | "ollama";
  embeddingModel: string | null;
  ollamaBaseUrl: string | null;
  secretWarning: string | null;
}

export interface DetectedCli {
  id: string;
  label: string;
  command: string;
  available: boolean;
}

export const AUTH_MODES = ["local", "required"] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

export const USER_ROLES = ["owner", "member"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export interface UserAccount {
  id: string;
  email: string;
  handle: string;
  displayName: string;
  role: UserRole;
  createdAt: string;
  updatedAt: string;
}

export interface AuthSessionInfo {
  user: UserAccount;
  authMode: AuthMode;
}

export const GIT_SYNC_DIRECTIONS = ["pull", "push", "bidirectional"] as const;
export type GitSyncDirection = (typeof GIT_SYNC_DIRECTIONS)[number];

export const JIRA_AUTH_MODES = ["basic", "bearer"] as const;
export type JiraAuthMode = (typeof JIRA_AUTH_MODES)[number];

export interface ProjectGitIntegration {
  projectId: string;
  provider: GitProviderId;
  baseUrl: string | null;
  owner: string;
  repo: string;
  defaultBaseBranch: string;
  username: string | null;
  hasToken: boolean;
  tokenPreview: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectJiraConfig {
  projectId: string;
  enabled: boolean;
  baseUrl: string;
  authMode: JiraAuthMode;
  email: string | null;
  hasToken: boolean;
  tokenPreview: string | null;
  projectKey: string;
  jqlFilter: string | null;
  syncDirection: GitSyncDirection;
  statusMapping: Record<string, string>;
  syncIntervalSeconds: number;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const APPROVAL_STATUSES = ["pending", "approved", "rejected"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export interface ApprovalRequest {
  id: string;
  projectId: string;
  cardId: string;
  roomId: string;
  agentRunId: string | null;
  action: string;
  status: ApprovalStatus;
  requestedBy: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  detail: string;
  createdAt: string;
  updatedAt: string;
}

export interface RemoteReviewComment {
  id: string;
  authorName: string;
  body: string;
  filePath: string | null;
  line: number | null;
  createdAt: string | null;
}

export interface RemoteCheckStatus {
  name: string;
  status: string;
  conclusion: string | null;
  url: string | null;
}
