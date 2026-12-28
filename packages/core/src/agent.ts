import type { AgentRunStatus, GuardedAction } from "./models.js";
import type { AgentPlan } from "./guardrails.js";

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
  cardId?: string;
  cwd?: string;
  signal?: AbortSignal;
  streamDelayMs?: number;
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
  buildArgs: (prompt: string) => string[];
}

export const CLI_AGENT_SPECS: readonly CliAgentSpec[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    command: "claude",
    buildArgs: (prompt) => ["-p", prompt],
  },
  {
    id: "codex",
    label: "Codex",
    command: "codex",
    buildArgs: (prompt) => ["exec", prompt],
  },
  {
    id: "opencode",
    label: "OpenCode",
    command: "opencode",
    buildArgs: (prompt) => ["run", prompt],
  },
];

export interface AgentDescriptor {
  id: string;
  label: string;
  kind: "local" | "cli";
  command: string | null;
  available: boolean;
}

export function actionLabel(action: GuardedAction): string {
  if (action === "open_pull_request") return "open pull request";
  return action;
}
