import { spawnSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import path from "node:path";

export interface CliCapabilities {
  permissionMode: boolean;
  permissionPrompts: boolean;
  allowedTools: boolean;
  disallowedTools: boolean;
  settings: boolean;
  streamJson: boolean;
  verbose: boolean;
  permissionModeAuto: boolean;
  sandboxAvailable: boolean;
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
    streamJson: false,
    verbose: false,
    permissionModeAuto: false,
    sandboxAvailable: false,
    codexAskForApproval: true,
    skipGitRepoCheck: true,
  };
}

export function detectCliCapabilities(command: string, pathEnv = process.env.PATH ?? ""): CliCapabilities {
  const cacheKey = `${command}\0${pathEnv}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const topHelp = readHelp(command, ["--help"], pathEnv);
  const execHelp = command === "codex" ? readHelp(command, ["exec", "--help"], pathEnv) : "";
  if (!topHelp && !execHelp) return conservativeCliCapabilities();

  const help = `${topHelp}\n${execHelp}`;
  const caps: CliCapabilities = {
    permissionMode: help.includes("--permission-mode"),
    permissionPrompts: help.includes("--permission-prompts"),
    allowedTools: help.includes("--allowedTools") || help.includes("--allowed-tools"),
    disallowedTools: help.includes("--disallowedTools") || help.includes("--disallowed-tools"),
    settings: help.includes("--settings"),
    streamJson: help.includes("--output-format"),
    verbose: help.includes("--verbose"),
    permissionModeAuto: permissionModeChoicesIncludeAuto(help),
    sandboxAvailable: command === "claude" ? detectClaudeSandboxAvailable(pathEnv) : false,
    codexAskForApproval: help.includes("--ask-for-approval") || help.includes("-a, --ask-for-approval"),
    skipGitRepoCheck: help.includes("--skip-git-repo-check"),
  };

  if (command === "codex" && !execHelp) {
    caps.skipGitRepoCheck = conservativeCliCapabilities().skipGitRepoCheck;
    return caps;
  }
  if (command === "codex" && !topHelp) {
    caps.codexAskForApproval = conservativeCliCapabilities().codexAskForApproval;
    return caps;
  }

  cache.set(cacheKey, caps);
  return caps;
}

export function clearCliCapabilityCache(): void {
  cache.clear();
}

export function permissionModeChoicesIncludeAuto(help: string): boolean {
  const index = help.indexOf("--permission-mode");
  if (index < 0) return false;
  const slice = help.slice(index, index + 600);
  const modes = [...slice.matchAll(/\b(acceptEdits|auto|bypassPermissions|default|dontAsk|plan|manual)\b/g)].map(
    (match) => match[1],
  );
  return modes.includes("auto") && modes.some((mode) => mode !== "auto");
}

export function detectClaudeSandboxAvailable(pathEnv = process.env.PATH ?? "", platform = process.platform): boolean {
  if (platform === "darwin") return true;
  if (platform !== "linux") return false;
  return commandOnPath("bwrap", pathEnv);
}

function commandOnPath(command: string, pathEnv: string): boolean {
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    try {
      accessSync(path.join(dir, command), constants.X_OK);
      return true;
    } catch {
      continue;
    }
  }
  return false;
}

function readHelp(command: string, args: string[], pathEnv: string): string {
  try {
    const result = spawnSync(command, args, {
      encoding: "utf8",
      timeout: 4000,
      env: { ...process.env, PATH: pathEnv },
    });
    if (result.error) return "";
    const text = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    return text;
  } catch {
    return "";
  }
}
