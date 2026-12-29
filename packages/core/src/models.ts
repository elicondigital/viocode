export const CARD_STATUSES = ["backlog", "in_progress", "review", "done"] as const;
export type DefaultCardStatus = (typeof CARD_STATUSES)[number];
export type CardStatus = string;

export const CARD_STATUS_LABELS: Record<DefaultCardStatus, string> = {
  backlog: "Backlog",
  in_progress: "In Progress",
  review: "Review",
  done: "Done",
};

export const DEFAULT_BOARD_COLUMNS: Array<{ key: DefaultCardStatus; label: string; color: string }> = [
  { key: "backlog", label: "Backlog", color: "muted" },
  { key: "in_progress", label: "In Progress", color: "info" },
  { key: "review", label: "Review", color: "hold" },
  { key: "done", label: "Done", color: "ok" },
];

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
  localPath?: string | null;
  gitProvider: GitProviderId | null;
  gitRemote: string | null;
  issueTracker: IssueTrackerId;
  groupId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectGroup {
  id: string;
  organizationId: string;
  name: string;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface Card {
  id: string;
  projectId: string;
  roomId: string;
  title: string;
  body: string;
  spec: string;
  plan: string;
  status: CardStatus;
  externalKey: string | null;
  branchName: string;
  worktreePath: string;
  pullRequestUrl: string | null;
  pullRequestNumber: number | null;
  pullRequestStatus: string | null;
  externalTracker: IssueTrackerId | null;
  externalUrl: string | null;
  agents?: CardAgentBadge[];
  messageCount?: number;
  additions?: number | null;
  deletions?: number | null;
  liveHandle?: string | null;
  liveName?: string | null;
  reviewReady?: boolean;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
}

export interface CardAgentBadge {
  id: string;
  name: string;
  handle: string;
  avatarUrl: string | null;
  role: string | null;
}

export const DM_PEER_KINDS = ["user", "agent"] as const;
export type DmPeerKind = (typeof DM_PEER_KINDS)[number];

export interface Room {
  id: string;
  organizationId: string | null;
  projectId: string | null;
  kind: RoomKind;
  title: string;
  cardId: string | null;
  participantIds: string[];
  workingDir: string | null;
  localPath?: string | null;
  dmUserId: string | null;
  dmPeerKind: DmPeerKind | null;
  dmPeerId: string | null;
  dmPeerName?: string | null;
  dmPeerHandle?: string | null;
  dmPeerAvatarUrl?: string | null;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
}

export interface DmCandidate {
  peerKind: DmPeerKind;
  peerId: string;
  name: string;
  handle: string;
  avatarUrl: string | null;
  existingRoomId: string | null;
}

export interface MentionRef {
  handle: string;
  kind: "agent" | "human";
  adapterId: string | null;
}

export interface MessageReactionSummary {
  emoji: string;
  count: number;
  reacted: boolean;
}

export interface MessageAttachment {
  id: string;
  organizationId: string;
  roomId: string;
  messageId: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  createdAt: string;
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
  parentMessageId: string | null;
  replyCount: number;
  reactions: MessageReactionSummary[];
  saved: boolean;
  attachments: MessageAttachment[];
  createdAt: string;
}

export interface SavedMessage {
  id: string;
  userId: string;
  organizationId: string;
  messageId: string;
  roomId: string;
  roomName: string;
  roomKind: RoomKind;
  cardId: string | null;
  projectId: string | null;
  authorName: string;
  body: string;
  createdAt: string;
  savedAt: string;
}

export interface ActiveAgentRun {
  id: string;
  roomId: string;
  adapterId: string;
  handle: string;
  name: string;
  status: AgentRunStatus;
  startedAt: string | null;
  parentMessageId: string | null;
  progress: string | null;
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

export interface WorkflowColumn {
  id: string;
  projectId: string;
  key: string;
  label: string;
  position: number;
  color: string | null;
  createdAt: string;
}

export interface BoardColumn {
  id: string;
  title: string;
  color: string | null;
  cards: Card[];
  total: number;
  hasMore: boolean;
}

export interface BoardQuery {
  limit?: number;
  offset?: number;
  status?: string;
  q?: string;
  limits?: Record<string, number>;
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
  organizationId: string | null;
  name: string;
  handle: string;
  provider: string;
  model: string | null;
  instructions: string;
  avatarUrl: string | null;
  envVars: AgentEnvVar[];
  createdAt: string;
  updatedAt: string;
}

export const MEMORY_SCOPES = ["agent", "project"] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

export const MEMORY_TIERS = ["consciousness", "memory", "collective"] as const;
export type MemoryTier = (typeof MEMORY_TIERS)[number];

export const CONTRIBUTOR_TYPES = ["user", "agent"] as const;
export type ContributorType = (typeof CONTRIBUTOR_TYPES)[number];

export interface AgentMemory {
  id: string;
  organizationId: string | null;
  agentId: string | null;
  projectId: string | null;
  scope: MemoryScope;
  tier: MemoryTier;
  text: string;
  tags: string[];
  metadata: Record<string, unknown>;
  sourceRoomId: string | null;
  sourceCardId: string | null;
  contributorType: ContributorType | null;
  contributorId: string | null;
  contributorName: string | null;
  score?: number;
  createdAt: string;
  updatedAt: string;
}

export const PROJECT_AGENT_ROLES = ["Coder", "DevOps", "Sysadmin", "Reviewer", "Architect"] as const;
export type SuggestedProjectAgentRole = (typeof PROJECT_AGENT_ROLES)[number];

export interface ProjectAgentRole {
  id: string;
  organizationId: string;
  projectId: string;
  agentId: string;
  role: string;
  responsibilities: string;
  agentName: string;
  agentHandle: string;
  avatarUrl: string | null;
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
  activeOrganizationId: string | null;
  createdAt: string;
  updatedAt: string;
}

export const ORGANIZATION_KINDS = ["personal", "organization"] as const;
export type OrganizationKind = (typeof ORGANIZATION_KINDS)[number];

export const ORGANIZATION_ROLES = ["owner", "admin", "member"] as const;
export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number];

export interface Organization {
  id: string;
  name: string;
  slug: string;
  kind: OrganizationKind;
  inviteCode: string | null;
  createdByUserId: string;
  memberCount: number;
  role: OrganizationRole;
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationMember {
  id: string;
  organizationId: string;
  userId: string;
  role: OrganizationRole;
  displayName: string;
  handle: string;
  email: string;
  createdAt: string;
}

export interface AuthSessionInfo {
  user: UserAccount;
  authMode: AuthMode;
  hosted?: boolean;
  allowSignup?: boolean;
  publicUrl?: string | null;
}

export interface AuthStatus {
  authMode: AuthMode;
  hosted: boolean;
  allowSignup: boolean;
  publicUrl: string | null;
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
  branchName: string | null;
  diffFingerprint: string | null;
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
