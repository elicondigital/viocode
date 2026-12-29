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
  if (sanitized.GITHUB_TOKEN && !sanitized.GH_TOKEN) env.GH_TOKEN = sanitized.GITHUB_TOKEN;
  if (sanitized.GH_TOKEN && !sanitized.GITHUB_TOKEN) env.GITHUB_TOKEN = sanitized.GH_TOKEN;
  delete env.GIT_ASKPASS;
  env.GIT_TERMINAL_PROMPT = "0";
  env.GCM_INTERACTIVE = "never";
  applyHostScopedGitCredentials(env, toolsDir);
  if (options.command === "opencode") {
    env.OPENCODE_PERMISSION = opencodePermissionJson(level);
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
  };
}

function applyHostScopedGitCredentials(env: NodeJS.ProcessEnv, toolsDir: string): void {
  const helper = `!${path.join(toolsDir, "viocode-git-credential")}`;
  const entries: Array<[string, string]> = [];
  if (env.GITHUB_TOKEN || env.GH_TOKEN) {
    entries.push(["credential.https://github.com.helper", helper]);
  }
  if (env.BITBUCKET_TOKEN) {
    entries.push(["credential.https://bitbucket.org.helper", helper]);
  }
  const serverHost = bitbucketServerHost(env.BITBUCKET_SERVER_BASE_URL);
  if (env.BITBUCKET_SERVER_TOKEN && serverHost) {
    entries.push([`credential.https://${serverHost}.helper`, helper]);
  }
  if (entries.length === 0) {
    delete env.GIT_CONFIG_COUNT;
    return;
  }
  env.GIT_CONFIG_COUNT = String(entries.length);
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
}

function bitbucketServerHost(baseUrl: string | undefined): string | null {
  if (!baseUrl) return null;
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "https:") return null;
    return url.hostname || null;
  } catch {
    return null;
  }
}
