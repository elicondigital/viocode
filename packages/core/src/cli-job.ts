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
import { defaultCliToolsDir, installCliTools, writeJobSecretsFile } from "./cli-tools.js";
import { applyHostScopedGitCredentials, disableAgentGitPush } from "./git-push.js";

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
  capabilities?: CliCapabilities;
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
  const permission: CliPermissionOptions = {
    level,
    cwdIsScratch,
    hasGitToken: hasGitHostToken(sanitized),
    capabilities,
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
  const heldSecrets: Record<string, string> = {};
  if (sanitized.GITHUB_TOKEN || sanitized.GH_TOKEN) {
    heldSecrets.GITHUB_TOKEN = sanitized.GITHUB_TOKEN || sanitized.GH_TOKEN || "";
    heldSecrets.GH_TOKEN = heldSecrets.GITHUB_TOKEN;
  }
  if (sanitized.BITBUCKET_TOKEN) heldSecrets.BITBUCKET_TOKEN = sanitized.BITBUCKET_TOKEN;
  if (sanitized.BITBUCKET_SERVER_TOKEN) heldSecrets.BITBUCKET_SERVER_TOKEN = sanitized.BITBUCKET_SERVER_TOKEN;
  if (sanitized.BITBUCKET_USERNAME) heldSecrets.BITBUCKET_USERNAME = sanitized.BITBUCKET_USERNAME;
  if (sanitized.BITBUCKET_SERVER_BASE_URL) heldSecrets.BITBUCKET_SERVER_BASE_URL = sanitized.BITBUCKET_SERVER_BASE_URL;
  if (Object.keys(heldSecrets).length > 0) {
    env.VIOCODE_JOB_SECRETS = writeJobSecretsFile(options.toolsRoot, heldSecrets);
  }
  delete env.GITHUB_TOKEN;
  delete env.GH_TOKEN;
  delete env.BITBUCKET_TOKEN;
  delete env.BITBUCKET_SERVER_TOKEN;
  delete env.GIT_ASKPASS;
  env.GIT_TERMINAL_PROMPT = "0";
  env.GCM_INTERACTIVE = "never";
  applyHostScopedGitCredentials(env, toolsDir, { hostsFromSecretsFile: true });
  disableAgentGitPush(env);
  if (options.command === "opencode") {
    env.OPENCODE_PERMISSION = opencodePermissionJson(level);
  }
  const secrets = secretValuesFromEnv({
    ...sanitized,
    ...heldSecrets,
  });
  return {
    args: buildCliArgs(options.command, prompt, permission),
    env,
    prompt,
    secrets,
    level,
    toolsDir,
  };
}
