import { spawnSync } from "node:child_process";

export interface CliCapabilities {
  permissionMode: boolean;
  permissionPrompts: boolean;
  allowedTools: boolean;
  disallowedTools: boolean;
  settings: boolean;
  codexAskForApproval: boolean;
  skipGitRepoCheck: boolean;
}

const cache = new Map<string, CliCapabilities>();

export function conservativeCliCapabilities(): CliCapabilities {
  return {
    permissionMode: true,
    permissionPrompts: false,
    allowedTools: true,
    disallowedTools: true,
    settings: true,
    codexAskForApproval: true,
    skipGitRepoCheck: true,
  };
}

export function detectCliCapabilities(command: string, pathEnv = process.env.PATH ?? ""): CliCapabilities {
  const cached = cache.get(`${command}\0${pathEnv}`);
  if (cached) return cached;
  const help = readHelp(command, pathEnv);
  const caps: CliCapabilities = {
    permissionMode: help.includes("--permission-mode"),
    permissionPrompts: help.includes("--permission-prompts"),
    allowedTools: help.includes("--allowedTools") || help.includes("--allowed-tools"),
    disallowedTools: help.includes("--disallowedTools") || help.includes("--disallowed-tools"),
    settings: help.includes("--settings"),
    codexAskForApproval: help.includes("--ask-for-approval") || help.includes("-a, --ask-for-approval"),
    skipGitRepoCheck: help.includes("--skip-git-repo-check"),
  };
  if (!help) {
    const fallback = conservativeCliCapabilities();
    cache.set(`${command}\0${pathEnv}`, fallback);
    return fallback;
  }
  cache.set(`${command}\0${pathEnv}`, caps);
  return caps;
}

function readHelp(command: string, pathEnv: string): string {
  try {
    const result = spawnSync(command, ["--help"], {
      encoding: "utf8",
      timeout: 4000,
      env: { ...process.env, PATH: pathEnv },
    });
    return `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  } catch {
    return "";
  }
}
