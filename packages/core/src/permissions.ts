import type { CliCapabilities } from "./cli-caps.js";
import { conservativeCliCapabilities } from "./cli-caps.js";
import { applyOpenCodeBlockedCommands, claudeBlockedCommandDenies, sessionBoundaryPrompt } from "./session-guard.js";

export const PERMISSION_LEVELS = ["read", "workspace", "full"] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];

export const DEFAULT_PERMISSION_LEVEL: PermissionLevel = "full";
export const RUNNER_ALLOWLIST_PROTOCOL_VERSION = 2;
export const LEGACY_INSTALLER_PERMISSION_LEVEL: PermissionLevel = "workspace";

export interface CliPermissionOptions {
  level: PermissionLevel;
  cwdIsScratch?: boolean;
  hasGitToken?: boolean;
  capabilities?: CliCapabilities;
  extraBlockedCommands?: string[];
  pathEnv?: string;
}

const LEVEL_RANK: Record<PermissionLevel, number> = {
  read: 0,
  workspace: 1,
  full: 2,
};

export function isPermissionLevel(value: unknown): value is PermissionLevel {
  return typeof value === "string" && (PERMISSION_LEVELS as readonly string[]).includes(value);
}

export function parsePermissionLevel(value: unknown, fallback: PermissionLevel = DEFAULT_PERMISSION_LEVEL): PermissionLevel {
  return isPermissionLevel(value) ? value : fallback;
}

export function resolveStoredPermissionLevel(stored: {
  permissions?: unknown;
  permissionsChosen?: unknown;
} | null | undefined): PermissionLevel {
  if (!stored) return DEFAULT_PERMISSION_LEVEL;
  if (stored.permissionsChosen === true && isPermissionLevel(stored.permissions)) return stored.permissions;
  if (stored.permissions === "read" || stored.permissions === "full") return stored.permissions;
  // Missing values, and the old installer default of workspace with no explicit choice, use the new card default.
  return DEFAULT_PERMISSION_LEVEL;
}

export function minPermissionLevel(left: PermissionLevel, right: PermissionLevel): PermissionLevel {
  return LEVEL_RANK[left] <= LEVEL_RANK[right] ? left : right;
}

export function isCardJob(options: { cardId?: string | null; roomKind?: "card" | "channel" | "dm" | null }): boolean {
  return Boolean(options.cardId) || options.roomKind === "card";
}

export function requestedPermissionForJob(options: {
  cardId?: string | null;
  roomKind?: "card" | "channel" | "dm" | null;
  requested?: string | null;
}): PermissionLevel {
  if (!isCardJob(options)) return "read";
  if (options.requested === "read") return "read";
  if (options.requested === "workspace") return "workspace";
  return "full";
}

export function effectivePermissionLevel(options: {
  cardId?: string | null;
  roomKind?: "card" | "channel" | "dm" | null;
  requested?: string | null;
  localMax: PermissionLevel;
}): PermissionLevel {
  if (!isCardJob(options)) return minPermissionLevel("read", options.localMax);
  if (options.requested === "read") return "read";
  if (options.requested === "workspace") return minPermissionLevel("workspace", options.localMax);
  return options.localMax;
}

export function permissionLevelLabel(level: PermissionLevel): string {
  if (level === "read") return "read";
  if (level === "full") return "full";
  return "workspace";
}

export function describePermissionLevel(level: PermissionLevel): string {
  if (level === "read") {
    return "Read files, inspect git history, search the web, and use ordinary read-only shell commands such as chained cat, grep, ls, cut, head, wc, git log, and cd. File edits, package installs, docker, push, and pull requests stay blocked.";
  }
  if (level === "full") {
    return "Default card level. File edits, arbitrary shell including chains, pipes, cd, heredocs and temp files, package managers, test runners, docker, built-in subagents, and the CLI's normal tools are allowed. Claude prefers auto mode. Codex uses danger-full-access so Docker works. OpenCode uses --auto. Push and opening a pull request still wait for Viocode approval. This level does not turn on Claude bypassPermissions. Detached session tools stay blocked. At this level that block is a guardrail, not a sandbox.";
  }
  return "Stricter local card level. Card work may edit files in the job worktree and run an allowlist of ordinary development commands. Chat stays at the read level. Push and opening a pull request stay behind Viocode approval when guardrails.yaml requires it.";
}

const BLOCKED_ENV_EXACT = new Set(
  [
    "PATH",
    "PATHEXT",
    "NODE_OPTIONS",
    "NODE_PATH",
    "NODE_DEBUG",
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "LD_AUDIT",
    "DYLD_INSERT_LIBRARIES",
    "DYLD_LIBRARY_PATH",
    "DYLD_FRAMEWORK_PATH",
    "DYLD_FORCE_FLAT_NAMESPACE",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "IFS",
    "ENV",
    "BASH_ENV",
    "CDPATH",
    "PROMPT_COMMAND",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_INDEX_FILE",
    "GIT_CONFIG",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_SYSTEM",
    "GIT_CONFIG_COUNT",
    "GIT_ASKPASS",
    "GIT_SSH",
    "GIT_SSH_COMMAND",
    "GIT_EXEC_PATH",
    "GIT_TEMPLATE_DIR",
    "SSH_ASKPASS",
    "SSH_ASKPASS_REQUIRE",
    "PYTHONPATH",
    "PYTHONHOME",
    "PYTHONSTARTUP",
    "RUBYLIB",
    "PERL5LIB",
    "PERL5OPT",
    "CLASSPATH",
    "npm_config_prefix",
    "NPM_CONFIG_PREFIX",
    "npm_config_userconfig",
    "NPM_CONFIG_USERCONFIG",
    "npm_config_globalconfig",
    "NPM_CONFIG_GLOBALCONFIG",
  ].map((key) => key.toUpperCase()),
);

const BLOCKED_ENV_PREFIXES = [
  "CLAUDE_",
  "CODEX_",
  "OPENCODE_",
  "VIOCODE_",
  "GIT_CONFIG_KEY_",
  "GIT_CONFIG_VALUE_",
  "DYLD_",
  "LD_",
];

export function isBlockedServerEnvKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return true;
  const upper = trimmed.toUpperCase();
  if (BLOCKED_ENV_EXACT.has(upper)) return true;
  if (upper.startsWith("NPM_CONFIG_")) return true;
  return BLOCKED_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

export function sanitizeServerEnv(env: Record<string, string> | undefined): Record<string, string> {
  const next: Record<string, string> = {};
  if (!env) return next;
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string") continue;
    if (isBlockedServerEnvKey(key)) continue;
    next[key] = value;
  }
  return next;
}

const SECRET_KEY_PATTERN = /TOKEN|SECRET|PASSWORD|PASSWD|PASS|API_KEY|APIKEY|PRIVATE_KEY|CREDENTIAL|AUTH|DSN|KEY/i;

const TOKEN_VALUE_PATTERNS = [
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgho_[A-Za-z0-9]{20,}\b/g,
  /\bghu_[A-Za-z0-9]{20,}\b/g,
  /\bghs_[A-Za-z0-9]{20,}\b/g,
  /\bghr_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bsk-[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];

export function isSecretEnvKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

export function looksLikeSecretValue(value: string): boolean {
  return TOKEN_VALUE_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(value);
  });
}

export function secretValuesFromEnv(env: Record<string, string> | undefined): string[] {
  if (!env) return [];
  const values: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!value) continue;
    if (isSecretEnvKey(key) || looksLikeSecretValue(value)) values.push(value);
  }
  return [...new Set(values)].sort((left, right) => right.length - left.length);
}

export function redactSecretValues(text: string, secrets: string[]): string {
  let next = text;
  for (const secret of secrets) {
    if (!secret) continue;
    next = next.split(secret).join("***");
  }
  for (const pattern of TOKEN_VALUE_PATTERNS) {
    pattern.lastIndex = 0;
    next = next.replace(pattern, "***");
  }
  return next;
}

function partialSecretTailLength(buffer: string, secrets: string[]): number {
  let keep = 0;
  for (const secret of secrets) {
    if (!secret || secret.length < 2) continue;
    const max = Math.min(secret.length - 1, buffer.length);
    for (let length = max; length > keep; length -= 1) {
      if (secret.startsWith(buffer.slice(-length))) {
        keep = length;
        break;
      }
    }
  }
  return keep;
}

export function createSecretRedactor(secrets: string[]): {
  push(chunk: string): string;
  flush(): string;
} {
  let pending = "";
  return {
    push(chunk: string): string {
      pending = redactSecretValues(pending + chunk, secrets);
      const keep = partialSecretTailLength(pending, secrets);
      const emit = pending.slice(0, pending.length - keep);
      pending = pending.slice(pending.length - keep);
      return emit;
    },
    flush(): string {
      const out = redactSecretValues(pending, secrets);
      pending = "";
      return out;
    },
  };
}

export function envNamesForPrompt(env: Record<string, string>): string[] {
  return Object.keys(env)
    .filter((key) => !isBlockedServerEnvKey(key))
    .sort((left, right) => left.localeCompare(right));
}

export function hasGitHostToken(env: Record<string, string>): boolean {
  return Boolean(env.GITHUB_TOKEN || env.GH_TOKEN || env.BITBUCKET_TOKEN || env.BITBUCKET_SERVER_TOKEN);
}

export function permissionPromptSection(options: {
  level: PermissionLevel;
  envNames: string[];
  cwdIsScratch?: boolean;
  extraBlockedCommands?: string[];
}): string {
  const names = options.envNames.length > 0 ? options.envNames.join(", ") : "(none)";
  const lines = [
    "Viocode job permissions:",
    `- Effective permission level: ${options.level}. ${describePermissionLevel(options.level)}`,
    `- Available environment variable names: ${names}. Values are not listed here.`,
    "- Do not print secret values. Do not run printenv, env, or echo on token variables. Do not put tokens on a command line, including $GITHUB_TOKEN or ${GITHUB_TOKEN}.",
    "- Claude Code denies commands whose arguments contain unchecked variable expansions. Use the helpers below instead.",
    "- To see whether GitHub credentials are present, run: viocode-github env",
    "- GitHub reads: viocode-github whoami ; viocode-github repos ; viocode-github search-repos QUERY ; viocode-github repo owner/name",
    "- More GitHub reads: viocode-github file owner/name path ; viocode-github dir owner/name [path] ; viocode-github branches owner/name ; viocode-github issues owner/name ; viocode-github issue owner/name NUMBER ; viocode-github prs owner/name ; viocode-github pr owner/name NUMBER ; viocode-github api /repos/owner/name",
    "- Bitbucket reads, when a Bitbucket token is present: viocode-bitbucket env ; viocode-bitbucket whoami ; viocode-bitbucket repos ; viocode-bitbucket repo workspace/slug",
    "- gh reads GITHUB_TOKEN from the environment. Prefer viocode-github. If you use gh, run gh auth status, gh repo view, or gh repo list with no token argument.",
    "- Git over HTTPS uses a host-scoped credential helper for github.com and the Bitbucket host. Do not write tokens into remotes, credential stores, or files.",
    "- Do not run git push, gh pr create, or otherwise open a pull request. When the work is finished and ready for review, emit [[CARD:READY]] [[/CARD]] and tell the user to review the diff on the card and approve the push there. Viocode pushes the card branch and opens the pull request only after that approval.",
  ];
  if (options.level === "read") {
    lines.push("- This is a chat job. Do not edit files, install packages, or run ordinary development commands. Read-only shell such as cat, grep, ls, cut, head, wc, git log, and cd is allowed.");
    if (options.cwdIsScratch) {
      lines.push("- The working directory is a scratch folder for this chat, not a project worktree.");
    }
  } else if (options.level === "full") {
    lines.push("- This is card work. Edit files, run package managers, tests, docker, and the other normal project commands. Still do not push or open a pull request. When the work is finished, emit [[CARD:READY]] [[/CARD]] and ask the user to approve the push on the card.");
  } else {
    lines.push("- This is card work at the stricter workspace level. Edit files in the job worktree and run ordinary development commands such as tests and typecheck. When the work is finished and the diff is ready, emit [[CARD:READY]] [[/CARD]] and ask the user to approve the push on the card.");
  }
  lines.push("", sessionBoundaryPrompt(options.extraBlockedCommands));
  return lines.join("\n");
}

const WORKSPACE_FILE_TOOLS = ["Read(./**)", "Read(./*)", "Edit(./**)", "Edit(./*)", "Write(./**)", "Write(./*)", "Glob", "Grep"];
const CHAT_FILE_TOOLS = ["Read", "Glob", "Grep", "WebSearch", "WebFetch"];
const FULL_TOOLS = "Bash,Read,Edit,Write,Glob,Grep,WebSearch,WebFetch,Task,Agent,NotebookEdit";
const FULL_FILE_TOOLS = "Read,Edit,Write,Glob,Grep,WebSearch,WebFetch,Task,Agent,NotebookEdit";
const SENSITIVE_PATH_DENIES = [
  "Read(~/.ssh/**)",
  "Edit(~/.ssh/**)",
  "Write(~/.ssh/**)",
  "Read(~/.aws/**)",
  "Read(~/.gnupg/**)",
  "Read(~/.config/gh/**)",
];
const CHAT_WRITE_DENIES = ["Edit", "Write", "NotebookEdit"];

const WORKSPACE_BASH = [
  "Bash(viocode-github *)",
  "Bash(viocode-bitbucket *)",
  "Bash(gh auth status)",
  "Bash(gh repo view *)",
  "Bash(gh repo list *)",
  "Bash(git status *)",
  "Bash(git diff *)",
  "Bash(git log *)",
  "Bash(git show *)",
  "Bash(git add *)",
  "Bash(git commit *)",
  "Bash(git branch *)",
  "Bash(git checkout *)",
  "Bash(git switch *)",
  "Bash(git restore *)",
  "Bash(git stash *)",
  "Bash(git rev-parse *)",
  "Bash(npm *)",
  "Bash(pnpm *)",
  "Bash(yarn *)",
  "Bash(bun *)",
  "Bash(npx *)",
  "Bash(node *)",
  "Bash(tsc *)",
  "Bash(vitest *)",
  "Bash(jest *)",
  "Bash(eslint *)",
  "Bash(prettier *)",
  "Bash(make *)",
  "Bash(python *)",
  "Bash(python3 *)",
  "Bash(pytest *)",
  "Bash(cargo *)",
  "Bash(go *)",
  "Bash(ls *)",
  "Bash(pwd)",
];

const CHAT_BASH = [
  "Bash(viocode-github *)",
  "Bash(viocode-bitbucket *)",
  "Bash(gh auth status)",
  "Bash(gh repo view *)",
  "Bash(gh repo list *)",
  "Bash(git status *)",
  "Bash(git diff *)",
  "Bash(git log *)",
  "Bash(git show *)",
  "Bash(git rev-parse *)",
  "Bash(ls *)",
  "Bash(ls)",
  "Bash(pwd)",
  "Bash(cat *)",
  "Bash(grep *)",
  "Bash(head *)",
  "Bash(tail *)",
  "Bash(wc *)",
  "Bash(cut *)",
  "Bash(cd *)",
  "Bash(echo *)",
];

export function claudeAllowedTools(level: PermissionLevel, capabilities?: CliCapabilities): string {
  if (level === "read") return [...CHAT_FILE_TOOLS, ...CHAT_BASH].join(",");
  if (level === "full") return capabilities?.permissionModeAuto ? FULL_FILE_TOOLS : FULL_TOOLS;
  return [...WORKSPACE_FILE_TOOLS, "WebSearch", "WebFetch", ...WORKSPACE_BASH].join(",");
}

export function claudeDisallowedTools(
  level: PermissionLevel = "full",
  extraBlockedCommands: readonly string[] = [],
  pathEnv = "",
): string {
  const denies = [
    "Bash(git push *)",
    "Bash(git push)",
    "Bash(gh pr create *)",
    "Bash(gh pr merge *)",
    "Bash(gh pr create)",
    ...SENSITIVE_PATH_DENIES,
    ...claudeBlockedCommandDenies(extraBlockedCommands, pathEnv),
  ];
  if (level === "read") denies.push(...CHAT_WRITE_DENIES);
  return denies.join(",");
}

export function claudePermissionMode(level: PermissionLevel, capabilities?: CliCapabilities): string {
  if (level === "read") return "dontAsk";
  if (level === "full") return capabilities?.permissionModeAuto ? "auto" : "dontAsk";
  return "acceptEdits";
}

export function claudeSettingsJson(level: PermissionLevel): string {
  if (level === "full") {
    return JSON.stringify({
      permissions: {
        blockReadsOutsideWorkingDirectories: false,
        blockWritesOutsideWorkingDirectories: false,
      },
    });
  }
  return JSON.stringify({
    permissions: {
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
    },
  });
}

export function buildClaudeArgs(prompt: string, options: CliPermissionOptions): string[] {
  const caps = options.capabilities ?? conservativeCliCapabilities();
  const args: string[] = [];
  if (caps.permissionMode) {
    args.push("--permission-mode", claudePermissionMode(options.level, caps));
  }
  if (caps.permissionPrompts) {
    args.push("--permission-prompts", "none");
  }
  if (caps.allowedTools) {
    args.push("--allowedTools", claudeAllowedTools(options.level, caps));
  }
  if (caps.disallowedTools) {
    args.push("--disallowedTools", claudeDisallowedTools(options.level, options.extraBlockedCommands, options.pathEnv));
  }
  if (caps.settings) {
    args.push("--settings", claudeSettingsJson(options.level));
  }
  if (caps.streamJson) {
    args.push("--output-format", "stream-json");
    if (caps.verbose) args.push("--verbose");
  }
  args.push("-p", prompt);
  return args;
}

export function codexSandboxMode(options: CliPermissionOptions): "read-only" | "workspace-write" | "danger-full-access" {
  if (options.level === "full") return "danger-full-access";
  if (options.level === "workspace") return "workspace-write";
  if (options.hasGitToken && options.cwdIsScratch) return "workspace-write";
  return "read-only";
}

export function buildCodexArgs(prompt: string, options: CliPermissionOptions): string[] {
  const caps = options.capabilities ?? conservativeCliCapabilities();
  const sandbox = codexSandboxMode(options);
  const args: string[] = [];
  if (caps.codexAskForApproval) args.push("-a", "never");
  args.push("exec", "--sandbox", sandbox);
  if (caps.skipGitRepoCheck) args.push("--skip-git-repo-check");
  if (sandbox === "workspace-write") {
    args.push("-c", "sandbox_workspace_write.network_access=true");
  }
  args.push(prompt);
  return args;
}

export function opencodePermissionJson(
  level: PermissionLevel,
  extraBlockedCommands: readonly string[] = [],
  pathEnv = "",
): string {
  if (level === "read") {
    return JSON.stringify({
      "*": "deny",
      read: "allow",
      glob: "allow",
      grep: "allow",
      list: "allow",
      webfetch: "allow",
      websearch: "allow",
      edit: "deny",
      bash: applyOpenCodeBlockedCommands(
        {
          "*": "deny",
          "viocode-github *": "allow",
          "viocode-bitbucket *": "allow",
          "gh auth status": "allow",
          "gh repo view *": "allow",
          "gh repo list *": "allow",
          "git status *": "allow",
          "git diff *": "allow",
          "git log *": "allow",
          "git show *": "allow",
          "git rev-parse *": "allow",
          "ls *": "allow",
          ls: "allow",
          pwd: "allow",
          "cat *": "allow",
          "grep *": "allow",
          "head *": "allow",
          "tail *": "allow",
          "wc *": "allow",
          "cut *": "allow",
          "cd *": "allow",
        },
        extraBlockedCommands,
        pathEnv,
      ),
    });
  }
  if (level === "full") {
    return JSON.stringify({
      edit: "allow",
      bash: applyOpenCodeBlockedCommands(
        {
          "*": "allow",
          "git push *": "deny",
          "git push": "deny",
          "gh pr create *": "deny",
          "gh pr create": "deny",
          "gh pr merge *": "deny",
        },
        extraBlockedCommands,
        pathEnv,
      ),
    });
  }
  const bash: Record<string, string> = { "*": "deny" };
  for (const rule of WORKSPACE_BASH) {
    const command = rule.slice("Bash(".length, -1);
    bash[command] = "allow";
  }
  bash["git push *"] = "deny";
  bash["git push"] = "deny";
  bash["gh pr create *"] = "deny";
  bash["gh pr create"] = "deny";
  return JSON.stringify({
    read: "allow",
    glob: "allow",
    grep: "allow",
    edit: "allow",
    webfetch: "allow",
    websearch: "allow",
    bash: applyOpenCodeBlockedCommands(bash, extraBlockedCommands, pathEnv),
  });
}

export function buildOpenCodeArgs(prompt: string, options: CliPermissionOptions): string[] {
  const args = ["run"];
  if (options.level === "full") args.push("--auto");
  args.push(prompt);
  return args;
}

const PERMISSION_DENIAL_PATTERN =
  /permission (to use|denied|required)|requires approval|not allowed to (use|run|edit|write)|denied by|auto-?denied|blocked by (the )?(sandbox|permission)|requested permissions|don't ask mode|dontAsk|operation not permitted|read-only file system|sandbox.*denied|docker\.sock|cannot connect to the docker/i;

export function detectPermissionDenial(text: string): boolean {
  return PERMISSION_DENIAL_PATTERN.test(text);
}

export function claudeAutoModeUnavailable(text: string): boolean {
  return /auto mode (isn'?t|is not) available|starting (the session )?in Manual|permission[- ]mode auto.{0,40}unavailable|auto mode is unavailable/i.test(
    text,
  );
}

export function claudeInitEventText(stdout: string): string {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(trimmed) as { type?: unknown; subtype?: unknown };
      if (parsed?.type === "system" && parsed?.subtype === "init") return trimmed;
    } catch {
      continue;
    }
  }
  return "";
}

export function claudeAutoUnavailableAtStartup(options: { stderr: string; stdout: string }): boolean {
  if (claudeAutoModeUnavailable(options.stderr)) return true;
  const init = claudeInitEventText(options.stdout);
  return Boolean(init) && claudeAutoModeUnavailable(init);
}

export function claudeUsedAutoMode(args: string[]): boolean {
  const index = args.indexOf("--permission-mode");
  return index >= 0 && args[index + 1] === "auto";
}

export function permissionDenialHint(options: {
  level: PermissionLevel;
  localMax?: PermissionLevel | string | null;
  runnerOutdated?: boolean;
}): string {
  const localMax = parsePermissionLevel(options.localMax, options.level);
  if (options.runnerOutdated) {
    return "The agent reported a permission denial. This runner is too old to apply the current card permissions. Copy the install command in Personal settings and rerun it on your computer.";
  }
  if (options.level === "read") {
    return "The agent reported a permission denial. Chat in a DM or channel stays read-only, so file edits, installs, and docker stay blocked. Ask for the same work on a card if it needs to change the repository.";
  }
  if (localMax === "workspace" || options.level === "workspace") {
    return "The agent reported a permission denial. This runner is on the stricter workspace level, which still uses a command allowlist. Run `~/.local/bin/viocode-runner permissions full` on that computer if card work should use package managers, docker, and ordinary shell commands.";
  }
  if (localMax === "read") {
    return "The agent reported a permission denial. This runner is set to the read permission level. Run `~/.local/bin/viocode-runner permissions full` on that computer to allow card work.";
  }
  return "The agent reported a permission denial. Check the local runner permission maximum with `~/.local/bin/viocode-runner permissions`. The server cannot raise that local level.";
}

export function buildCliArgs(command: string, prompt: string, options: CliPermissionOptions): string[] {
  if (command === "claude") return buildClaudeArgs(prompt, options);
  if (command === "codex") return buildCodexArgs(prompt, options);
  if (command === "opencode") return buildOpenCodeArgs(prompt, options);
  return [prompt];
}
