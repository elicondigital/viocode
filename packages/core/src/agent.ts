import type { AgentRunStatus, GuardedAction } from "./models.js";
import type { AgentPlan } from "./guardrails.js";
import { conservativeCliCapabilities } from "./cli-caps.js";
import { buildCliArgs, DEFAULT_PERMISSION_LEVEL } from "./permissions.js";

export interface AgentStreamEvent {
  type: "status" | "token" | "error" | "done";
  text?: string;
  status?: AgentRunStatus;
  message?: string;
}

export interface AgentRunResult {
  status: "succeeded" | "failed" | "cancelled";
  output: string;
  plan?: AgentPlan;
}

export interface AgentRunInput {
  prompt: string;
  roomId: string;
  roomKind?: "card" | "channel" | "dm";
  cardId?: string;
  cwd?: string;
  signal?: AbortSignal;
  streamDelayMs?: number;
  instructions?: string;
  memories?: string[];
  env?: Record<string, string>;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface AgentEventSink {
  emit(event: AgentStreamEvent): void;
}

export interface AgentAdapter {
  readonly id: string;
  readonly label: string;
  available(): Promise<boolean>;
  run(input: AgentRunInput, sink: AgentEventSink): Promise<AgentRunResult>;
}

export interface CliAgentSpec {
  id: string;
  label: string;
  command: string;
  buildArgs: (prompt: string, options?: { level?: "read" | "workspace" | "full"; cwdIsScratch?: boolean; hasGitToken?: boolean }) => string[];
}

export const AGENT_PROVIDERS = [
  "cli-claude",
  "api-claude",
  "cli-codex",
  "api-codex",
  "api-openai",
  "cli-opencode",
  "mock",
] as const;
export type AgentProviderId = (typeof AGENT_PROVIDERS)[number];

export const CLI_AGENT_SPECS: readonly CliAgentSpec[] = [
  {
    id: "cli-claude",
    label: "Claude Code",
    command: "claude",
    buildArgs: (prompt, options) =>
      buildCliArgs("claude", prompt, {
        level: options?.level ?? DEFAULT_PERMISSION_LEVEL,
        cwdIsScratch: options?.cwdIsScratch,
        hasGitToken: options?.hasGitToken,
        capabilities: conservativeCliCapabilities(),
      }),
  },
  {
    id: "cli-codex",
    label: "Codex",
    command: "codex",
    buildArgs: (prompt, options) =>
      buildCliArgs("codex", prompt, {
        level: options?.level ?? DEFAULT_PERMISSION_LEVEL,
        cwdIsScratch: options?.cwdIsScratch,
        hasGitToken: options?.hasGitToken,
        capabilities: conservativeCliCapabilities(),
      }),
  },
  {
    id: "cli-opencode",
    label: "OpenCode",
    command: "opencode",
    buildArgs: (prompt, options) =>
      buildCliArgs("opencode", prompt, {
        level: options?.level ?? DEFAULT_PERMISSION_LEVEL,
        cwdIsScratch: options?.cwdIsScratch,
        hasGitToken: options?.hasGitToken,
        capabilities: conservativeCliCapabilities(),
      }),
  },
];

export interface AgentDescriptor {
  id: string;
  label: string;
  kind: "local" | "cli" | "api";
  command: string | null;
  available: boolean;
}

export function actionLabel(action: GuardedAction): string {
  if (action === "open_pull_request") return "open pull request";
  return action;
}

export function isAgentProviderId(value: string): value is AgentProviderId {
  return (AGENT_PROVIDERS as readonly string[]).includes(value);
}
