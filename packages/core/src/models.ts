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
