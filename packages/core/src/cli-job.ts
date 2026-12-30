import path from "node:path";
import { detectCliCapabilities, type CliCapabilities } from "./cli-caps.js";
import {
  buildCliArgs,
  effectivePermissionLevel,
  envNamesForPrompt,
  hasGitHostToken,
  opencodePermissionJson,
  parsePermissionLevel,
  permissionPromptSection,
  sanitizeServerEnv,
  secretValuesFromEnv,
  type CliPermissionOptions,
  type PermissionLevel,
} from "./permissions.js";
import { defaultCliToolsDir, installCliTools } from "./cli-tools.js";
import { applyHostScopedGitCredentials, disableAgentGitPush } from "./git-push.js";
import { defaultCliShimsDir, installBlockedCommandShims, opencodeConfigContent, resolveCommandPath } from "./session-guard.js";

export interface PreparedCliJob {
  args: string[];
  env: NodeJS.ProcessEnv;
  prompt: string;
  secrets: string[];
  level: PermissionLevel;
  toolsDir: string;
  shimsDir: string;
  spawnCommand: string;
}

export function prepareCliJob(options: {
  command: string;
  prompt: string;
  serverEnv?: Record<string, string>;
  localMax?: PermissionLevel | string | null;
  requested?: string | null;
  cardId?: string | null;
  roomKind?: "card" | "channel" | "dm" | null;
  cwd?: string | null;
  scratchRoot?: string | null;
  toolsRoot: string;
  baseEnv?: NodeJS.ProcessEnv;
  capabilities?: CliCapabilities;
  extraBlockedCommands?: string[];
}): PreparedCliJob {
  const localMax = parsePermissionLevel(options.localMax);
  const level = effectivePermissionLevel({
    cardId: options.cardId,
    roomKind: options.roomKind,
    requested: options.requested,
    localMax,
  });
  const sanitized = sanitizeServerEnv(options.serverEnv);
  const toolsDir = installCliTools(defaultCliToolsDir(options.toolsRoot));
  const cwdIsScratch = Boolean(
    options.cwd && options.scratchRoot && path.resolve(options.cwd).startsWith(path.resolve(options.scratchRoot)),
  );
  const capabilities = options.capabilities ?? detectCliCapabilities(options.command, options.baseEnv?.PATH ?? process.env.PATH ?? "");
  const extraBlockedCommands = options.extraBlockedCommands ?? [];
  const permission: CliPermissionOptions = {
    level,
    cwdIsScratch,
    hasGitToken: hasGitHostToken(sanitized),
    capabilities,
    extraBlockedCommands,
  };
  const prompt = `${permissionPromptSection({
    level,
    envNames: envNamesForPrompt(sanitized),
    cwdIsScratch,
    extraBlockedCommands,
  })}\n\n${options.prompt}`;
  const base = { ...(options.baseEnv ?? process.env) };
  const spawnCommand = resolveCommandPath(options.command, base.PATH ?? "") ?? options.command;
  const shimsDir = defaultCliShimsDir(options.toolsRoot);
  installBlockedCommandShims(shimsDir, extraBlockedCommands, [toolsDir]);
  const env: NodeJS.ProcessEnv = { ...base, ...sanitized };
  const delimiter = path.delimiter;
  env.PATH = `${shimsDir}${delimiter}${toolsDir}${delimiter}${base.PATH ?? ""}`;
  if (sanitized.GITHUB_TOKEN && !sanitized.GH_TOKEN) env.GH_TOKEN = sanitized.GITHUB_TOKEN;
  if (sanitized.GH_TOKEN && !sanitized.GITHUB_TOKEN) env.GITHUB_TOKEN = sanitized.GH_TOKEN;
  delete env.GIT_ASKPASS;
  env.GIT_TERMINAL_PROMPT = "0";
  env.GCM_INTERACTIVE = "never";
  applyHostScopedGitCredentials(env, toolsDir);
  disableAgentGitPush(env);
  if (options.command === "opencode") {
    const permissionJson = opencodePermissionJson(level, extraBlockedCommands);
    env.OPENCODE_PERMISSION = permissionJson;
    env.OPENCODE_CONFIG_CONTENT = opencodeConfigContent(JSON.parse(permissionJson));
  }
  const secrets = secretValuesFromEnv({
    ...sanitized,
    GH_TOKEN: env.GH_TOKEN ?? "",
    GITHUB_TOKEN: env.GITHUB_TOKEN ?? "",
  });
  return {
    args: buildCliArgs(options.command, prompt, permission),
    env,
    prompt,
    secrets,
    level,
    toolsDir,
    shimsDir,
    spawnCommand,
  };
}
