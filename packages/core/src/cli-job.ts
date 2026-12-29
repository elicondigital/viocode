import path from "node:path";
import {
  buildCliArgs,
  effectivePermissionLevel,
  envNamesForPrompt,
  hasGitHostToken,
  opencodePermissionJson,
  parsePermissionLevel,
  permissionPromptSection,
  requestedPermissionForJob,
  sanitizeServerEnv,
  secretValuesFromEnv,
  type CliPermissionOptions,
  type PermissionLevel,
} from "./permissions.js";
import { defaultCliToolsDir, installCliTools } from "./cli-tools.js";

export interface PreparedCliJob {
  args: string[];
  env: NodeJS.ProcessEnv;
  prompt: string;
  secrets: string[];
  level: PermissionLevel;
  toolsDir: string;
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
}): PreparedCliJob {
  const localMax = parsePermissionLevel(options.localMax);
  const requested = requestedPermissionForJob({
    cardId: options.cardId,
    roomKind: options.roomKind,
    requested: options.requested,
  });
  const level = effectivePermissionLevel(requested, localMax);
  const sanitized = sanitizeServerEnv(options.serverEnv);
  const toolsDir = installCliTools(defaultCliToolsDir(options.toolsRoot));
  const cwdIsScratch = Boolean(
    options.cwd && options.scratchRoot && path.resolve(options.cwd).startsWith(path.resolve(options.scratchRoot)),
  );
  const permission: CliPermissionOptions = {
    level,
    cwdIsScratch,
    hasGitToken: hasGitHostToken(sanitized),
  };
  const prompt = `${permissionPromptSection({
    level,
    envNames: envNamesForPrompt(sanitized),
    cwdIsScratch,
  })}\n\n${options.prompt}`;
  const base = { ...(options.baseEnv ?? process.env) };
  const env: NodeJS.ProcessEnv = { ...base, ...sanitized };
  const delimiter = path.delimiter;
  env.PATH = `${toolsDir}${delimiter}${base.PATH ?? ""}`;
  if (sanitized.GITHUB_TOKEN && !sanitized.GH_TOKEN) env.GH_TOKEN = sanitized.GITHUB_TOKEN;
  if (sanitized.GH_TOKEN && !sanitized.GITHUB_TOKEN) env.GITHUB_TOKEN = sanitized.GH_TOKEN;
  env.GIT_ASKPASS = path.join(toolsDir, "viocode-git-askpass");
  env.GIT_TERMINAL_PROMPT = "0";
  env.GCM_INTERACTIVE = "never";
  if (options.command === "opencode") {
    env.OPENCODE_PERMISSION = opencodePermissionJson(level);
  }
  const secrets = secretValuesFromEnv({ ...sanitized, GH_TOKEN: env.GH_TOKEN ?? "", GITHUB_TOKEN: env.GITHUB_TOKEN ?? "" });
  return {
    args: buildCliArgs(options.command, prompt, permission),
    env,
    prompt,
    secrets,
    level,
    toolsDir,
  };
}
