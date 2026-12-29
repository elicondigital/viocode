export const PERMISSION_LEVELS = ["read", "workspace", "full"] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];

export const DEFAULT_PERMISSION_LEVEL: PermissionLevel = "workspace";
export const RUNNER_ALLOWLIST_PROTOCOL_VERSION = 2;

export interface CliPermissionOptions {
  level: PermissionLevel;
  cwdIsScratch?: boolean;
  hasGitToken?: boolean;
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

export function minPermissionLevel(left: PermissionLevel, right: PermissionLevel): PermissionLevel {
  return LEVEL_RANK[left] <= LEVEL_RANK[right] ? left : right;
}

export function requestedPermissionForJob(options: {
  cardId?: string | null;
  roomKind?: "card" | "channel" | "dm" | null;
  requested?: string | null;
}): PermissionLevel {
  if (isPermissionLevel(options.requested)) return options.requested;
  if (options.cardId || options.roomKind === "card") return "workspace";
  return "read";
}

export function effectivePermissionLevel(requested: PermissionLevel, localMax: PermissionLevel): PermissionLevel {
  return minPermissionLevel(requested, localMax);
}

export function permissionLevelLabel(level: PermissionLevel): string {
  if (level === "read") return "read";
  if (level === "full") return "full";
  return "workspace";
}

export function describePermissionLevel(level: PermissionLevel): string {
  if (level === "read") {
    return "Read files, inspect git history, and use the pre-approved GitHub helper. File edits, ordinary development commands, push, and pull requests stay blocked.";
  }
  if (level === "full") {
    return "Card work may use a broader CLI mode. Push and opening a pull request still wait for Viocode approval when guardrails.yaml requires it. This level does not turn on Claude bypassPermissions or Codex sandbox bypass.";
  }
  return "Card work may edit files in the job worktree and run ordinary development commands. Chat stays at the read level. Push and opening a pull request stay behind Viocode approval when guardrails.yaml requires it.";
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

export function secretValuesFromEnv(env: Record<string, string> | undefined): string[] {
  if (!env) return [];
  const values: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!value || value.length < 8) continue;
    if (isSecretEnvKey(key) || value.length >= 12) values.push(value);
  }
  return [...new Set(values)].sort((left, right) => right.length - left.length);
}

export function isSecretEnvKey(key: string): boolean {
  return /TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY|CREDENTIAL/i.test(key);
}

export function redactSecretValues(text: string, secrets: string[]): string {
  let next = text;
  for (const secret of secrets) {
    if (!secret) continue;
    next = next.split(secret).join("***");
  }
  return next;
}

export function createSecretRedactor(secrets: string[]): {
  push(chunk: string): string;
  flush(): string;
} {
  const longest = secrets.reduce((max, secret) => Math.max(max, secret.length), 0);
  let pending = "";
  return {
    push(chunk: string): string {
      pending += chunk;
      if (longest <= 1) {
        const out = redactSecretValues(pending, secrets);
        pending = "";
        return out;
      }
      const keep = Math.min(pending.length, longest - 1);
      const emit = pending.slice(0, pending.length - keep);
      pending = pending.slice(pending.length - keep);
      return redactSecretValues(emit, secrets);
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
}): string {
  const names = options.envNames.length > 0 ? options.envNames.join(", ") : "(none)";
  const lines = [
    "Viocode job permissions:",
    `- Effective permission level: ${options.level}. ${describePermissionLevel(options.level)}`,
    `- Available environment variable names: ${names}. Values are not listed here.`,
    "- Do not print secret values. Do not run printenv, env, or echo on token variables. Do not put tokens on a command line, including $GITHUB_TOKEN or ${GITHUB_TOKEN}.",
    "- Claude Code denies commands whose arguments contain unchecked variable expansions. Use the helpers below instead.",
    "- To see whether GitHub credentials are present, run: viocode-github env",
    "- GitHub reads: viocode-github whoami ; viocode-github repos ; viocode-github repo owner/name",
    "- Bitbucket reads, when a Bitbucket token is present: viocode-bitbucket env ; viocode-bitbucket whoami ; viocode-bitbucket repos ; viocode-bitbucket repo workspace/slug",
    "- gh reads GITHUB_TOKEN from the environment. Prefer viocode-github. If you use gh, run gh auth status, gh repo view, or gh repo list with no token argument.",
    "- Git over HTTPS uses a credential helper that reads the token from the environment. Do not write tokens into remotes, credential stores, or files.",
    "- Do not run git push, gh pr create, or otherwise open a pull request. Viocode holds those actions for a person when guardrails.yaml requires approval.",
  ];
  if (options.level === "read") {
    lines.push("- This is a chat job. Do not edit files, install packages, or run ordinary development commands.");
    if (options.cwdIsScratch) {
      lines.push("- The working directory is a scratch folder for this chat, not a project worktree.");
    }
  } else {
    lines.push("- This is card work. Edit files in the job worktree and run ordinary development commands such as tests and typecheck.");
  }
  return lines.join("\n");
}

export function claudeAllowedTools(level: PermissionLevel): string {
  if (level === "read") {
    return [
      "Read",
      "Glob",
      "Grep",
      "Bash(viocode-github *)",
      "Bash(viocode-bitbucket *)",
      "Bash(gh auth status)",
      "Bash(gh repo view *)",
      "Bash(gh repo list *)",
      "Bash(git status *)",
      "Bash(git diff *)",
      "Bash(git log *)",
      "Bash(git show *)",
    ].join(",");
  }
  return "Bash,Read,Edit,Write,Glob,Grep";
}

export function claudeDisallowedTools(): string {
  return ["Bash(git push *)", "Bash(git push)", "Bash(gh pr create *)", "Bash(gh pr merge *)", "Bash(gh pr create)"].join(",");
}

export function claudePermissionMode(level: PermissionLevel): string {
  if (level === "read") return "dontAsk";
  if (level === "full") return "auto";
  return "acceptEdits";
}

export function buildClaudeArgs(prompt: string, options: CliPermissionOptions): string[] {
  return [
    "--permission-mode",
    claudePermissionMode(options.level),
    "--permission-prompts",
    "none",
    "--allowedTools",
    claudeAllowedTools(options.level),
    "--disallowedTools",
    claudeDisallowedTools(),
    "-p",
    prompt,
  ];
}

export function codexSandboxMode(options: CliPermissionOptions): "read-only" | "workspace-write" | "danger-full-access" {
  if (options.level === "full") return "danger-full-access";
  if (options.level === "workspace") return "workspace-write";
  if (options.hasGitToken && options.cwdIsScratch) return "workspace-write";
  return "read-only";
}

export function buildCodexArgs(prompt: string, options: CliPermissionOptions): string[] {
  const sandbox = codexSandboxMode(options);
  const args = ["-a", "never", "exec", "--sandbox", sandbox, "--skip-git-repo-check"];
  if (sandbox === "workspace-write") {
    args.push("-c", "sandbox_workspace_write.network_access=true");
  }
  args.push(prompt);
  return args;
}

export function opencodePermissionJson(level: PermissionLevel): string {
  if (level === "read") {
    return JSON.stringify({
      "*": "deny",
      read: "allow",
      glob: "allow",
      grep: "allow",
      list: "allow",
      edit: "deny",
      bash: {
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
      },
    });
  }
  return JSON.stringify({
    edit: "allow",
    bash: {
      "*": "allow",
      "git push *": "deny",
      "git push": "deny",
      "gh pr create *": "deny",
      "gh pr create": "deny",
      "gh pr merge *": "deny",
    },
  });
}

export function buildOpenCodeArgs(prompt: string, options: CliPermissionOptions): string[] {
  const args = ["run"];
  if (options.level === "full") args.push("--auto");
  args.push(prompt);
  return args;
}

export function buildCliArgs(command: string, prompt: string, options: CliPermissionOptions): string[] {
  if (command === "claude") return buildClaudeArgs(prompt, options);
  if (command === "codex") return buildCodexArgs(prompt, options);
  if (command === "opencode") return buildOpenCodeArgs(prompt, options);
  return [prompt];
}
