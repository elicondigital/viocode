import type { PathDecision } from "./guardrails.js";

export const RUNNER_CLI_COMMANDS = ["claude", "codex", "opencode", "git"] as const;
export type RunnerCliCommand = (typeof RUNNER_CLI_COMMANDS)[number];

export const RUNNER_JOB_COMMANDS = ["claude", "codex", "opencode", "mock"] as const;
export type RunnerJobCommand = (typeof RUNNER_JOB_COMMANDS)[number];

export interface RunnerCliDetection {
  claude: boolean;
  codex: boolean;
  opencode: boolean;
  git: boolean;
}

export const RUNNER_PROTOCOL_VERSION = 5;
export const RUNNER_PUSH_PROTOCOL_VERSION = 4;
export const RUNNER_SELF_UPDATE_PROTOCOL_VERSION = 5;
export const RUNNER_VERSION = "0.4.0";

export interface RunnerPathInspection {
  path: string;
  resolvedPath: string | null;
  exists: boolean;
  isDirectory: boolean;
  isGitRepo: boolean;
  allowed: boolean;
  message: string | null;
}

export interface ConnectedRunnerInfo {
  id: string;
  name: string;
  hostname: string;
  status: "online";
  clis: RunnerCliDetection;
  repos: string[];
  allowedFolders: string[];
  protocolVersion: number;
  needsUpgrade: boolean;
  permissionLevel?: string | null;
  version?: string | null;
  autoUpdate?: boolean | null;
  canSelfUpdate: boolean;
  lastSeen: string;
}

export interface RunnerGuardrailReport {
  paths: PathDecision[];
}

export type RunnerClientMessage =
  | {
      type: "runner:hello";
      runnerId: string;
      name: string;
      hostname: string;
      clis: RunnerCliDetection;
      repos: string[];
      protocolVersion?: number;
      allowedFolders?: string[];
      permissionLevel?: string;
      version?: string;
      autoUpdate?: boolean;
    }
  | { type: "runner:heartbeat"; runnerId: string }
  | {
      type: "runner:inspect-result";
      requestId: string;
      ok: boolean;
      allowedFolders?: string[];
      repos?: string[];
      inspection?: RunnerPathInspection;
      message?: string;
    }
  | { type: "runner:chunk"; jobId: string; stream: "stdout" | "stderr"; text: string }
  | {
      type: "runner:complete";
      jobId: string;
      status: "succeeded" | "failed" | "cancelled";
      output: string;
      changedFiles: string[];
      unifiedDiff: string;
      worktreePath: string | null;
      guardrails?: RunnerGuardrailReport;
    }
  | { type: "runner:error"; jobId: string; message: string }
  | {
      type: "runner:diff-result";
      requestId: string;
      ok: boolean;
      unifiedDiff?: string;
      changedFiles?: string[];
      worktreePath?: string | null;
      message?: string;
    }
  | {
      type: "runner:push-result";
      requestId: string;
      ok: boolean;
      branchName?: string;
      headSha?: string;
      committed?: boolean;
      usedExistingCredentials?: boolean;
      remoteUrl?: string;
      defaultBaseBranch?: string;
      message?: string;
      code?: string;
    };

export type RunnerServerMessage =
  | { type: "runner:welcome"; runnerId: string }
  | { type: "runner:ping" }
  | {
      type: "runner:execute";
      jobId: string;
      runId: string;
      roomId: string;
      cardId: string | null;
      adapterId: string;
      command: RunnerJobCommand;
      prompt: string;
      instructions?: string;
      memories?: string[];
      env?: Record<string, string>;
      repoPath: string | null;
      branchName: string | null;
      worktreePath: string | null;
      roomKind?: "card" | "channel" | "dm";
      requestedPermission?: string;
    }
  | {
      type: "runner:diff";
      requestId: string;
      cardId: string;
      repoPath: string;
      branchName: string;
      worktreePath: string;
    }
  | {
      type: "runner:inspect";
      requestId: string;
      path?: string | null;
    }
  | {
      type: "runner:push";
      requestId: string;
      cardId: string;
      repoPath: string;
      branchName: string;
      worktreePath: string;
      remoteUrl: string;
      defaultBaseBranch: string;
      commitMessage: string;
      diffFingerprint?: string | null;
      env?: Record<string, string>;
    };

export function cliCommandForAdapter(adapterId: string): RunnerJobCommand | null {
  if (adapterId === "cli-claude" || adapterId === "claude-code" || adapterId === "claude") return "claude";
  if (adapterId === "cli-codex" || adapterId === "codex") return "codex";
  if (adapterId === "cli-opencode" || adapterId === "opencode") return "opencode";
  if (adapterId === "mock") return "mock";
  return null;
}

export function isLocalCliAdapter(adapterId: string): boolean {
  const command = cliCommandForAdapter(adapterId);
  return command === "claude" || command === "codex" || command === "opencode";
}
