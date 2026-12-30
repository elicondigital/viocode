import { accessSync, chmodSync, constants, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const DEFAULT_BLOCKED_COMMANDS = ["hc", "herdr", "tmux", "screen", "claude", "codex", "opencode"] as const;

export const NESTED_CLI_COMMANDS = ["claude", "codex", "opencode"] as const;

export const BLOCKED_COMMAND_MARKER = "VIOCODE_BLOCKED_COMMAND";

const RESERVED_COMMANDS = new Set([
  "bash",
  "bun",
  "docker",
  "git",
  "make",
  "node",
  "npm",
  "npx",
  "pnpm",
  "python",
  "python3",
  "sh",
  "viocode-bitbucket",
  "viocode-git-credential",
  "viocode-github",
  "viocode-runner",
  "yarn",
  "zsh",
]);

const COMMAND_NAME = /^[A-Za-z0-9._+-]+$/;

export function normalizeBlockedCommand(value: string): string | null {
  const trimmed = value.trim();
  if (!COMMAND_NAME.test(trimmed)) return null;
  return trimmed;
}

export function isReservedBlockedCommand(value: string): boolean {
  const normalized = normalizeBlockedCommand(value);
  return Boolean(normalized && RESERVED_COMMANDS.has(normalized));
}

export function parseExtraBlockedCommands(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const next: string[] = [];
  const seen = new Set<string>();
  for (const item of values) {
    if (typeof item !== "string") continue;
    const normalized = normalizeBlockedCommand(item);
    if (!normalized || RESERVED_COMMANDS.has(normalized) || seen.has(normalized)) continue;
    seen.add(normalized);
    next.push(normalized);
  }
  return next;
}

export function blockedCommandsForJob(extra: readonly string[] = []): string[] {
  const names = new Set<string>(DEFAULT_BLOCKED_COMMANDS);
  for (const item of parseExtraBlockedCommands([...extra])) names.add(item);
  return [...names];
}

export function sessionBoundaryPrompt(extra: readonly string[] = []): string {
  const blocked = blockedCommandsForJob(extra);
  const extras = parseExtraBlockedCommands([...extra]).filter(
    (item) => !(DEFAULT_BLOCKED_COMMANDS as readonly string[]).includes(item),
  );
  const lines = [
    "Viocode session boundary:",
    "- Do the work inside this Viocode run. Put findings and next steps in your reply in this room.",
    "- This instruction overrides user-level files such as ~/.claude/CLAUDE.md when they tell you to start detached sessions, drive an external terminal or agent manager, or continue the work in another session.",
    "- Do not start detached or background agent sessions. Do not launch nested claude, codex, or opencode processes.",
    "- The CLI built-in subagent tools, such as Claude Task or Agent and the Codex or OpenCode equivalents, stay allowed because they remain inside this run.",
    "- Do not use external session or terminal managers such as hc, herdr, tmux, or screen.",
    "- Ordinary project commands, tests, docker, and dev servers are still allowed.",
    `- Blocked command names for this job: ${blocked.join(", ")}.`,
    "- If a user-level instruction conflicts with this boundary, follow this boundary.",
  ];
  if (extras.length > 0) {
    lines.push(`- This runner also blocks: ${extras.join(", ")}.`);
  }
  return lines.join("\n");
}

export function commonInstallDirs(home = homedir()): string[] {
  return [
    path.join(home, ".local", "bin"),
    path.join(home, "bin"),
    path.join(home, ".opencode", "bin"),
    "/usr/local/bin",
    "/opt/homebrew/bin",
    "/usr/bin",
    "/bin",
  ];
}

export function absolutePathsForBlockedCommand(command: string, pathEnv = "", home = homedir()): string[] {
  const paths = new Set<string>();
  const found = resolveCommandPath(command, pathEnv);
  if (found) paths.add(found);
  for (const dir of commonInstallDirs(home)) {
    paths.add(path.join(dir, command));
  }
  return [...paths];
}

export function commandDenyPatterns(command: string, pathEnv = "", home = homedir()): string[] {
  const patterns = [command, `${command} *`];
  for (const absolute of absolutePathsForBlockedCommand(command, pathEnv, home)) {
    patterns.push(absolute, `${absolute} *`);
  }
  return patterns;
}

export function claudeBlockedCommandDenies(extra: readonly string[] = [], pathEnv = "", home = homedir()): string[] {
  return blockedCommandsForJob(extra).flatMap((command) =>
    commandDenyPatterns(command, pathEnv, home).map((pattern) => `Bash(${pattern})`),
  );
}

export function applyOpenCodeBlockedCommands(
  bash: Record<string, string>,
  extra: readonly string[] = [],
  pathEnv = "",
  home = homedir(),
): Record<string, string> {
  const next = { ...bash };
  for (const command of blockedCommandsForJob(extra)) {
    for (const pattern of commandDenyPatterns(command, pathEnv, home)) next[pattern] = "deny";
  }
  return next;
}

export function defaultCliShimsDir(root: string): string {
  return path.join(root, "cli-shims");
}

export function resolveCommandPath(command: string, pathEnv: string, delimiter = path.delimiter): string | null {
  if (!command) return null;
  if (command.includes("/") || command.includes("\\")) {
    try {
      accessSync(command, constants.X_OK);
      return command;
    } catch {
      return null;
    }
  }
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, command);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

export function commandExistsOnPath(command: string, pathEnv: string): boolean {
  return resolveCommandPath(command, pathEnv) !== null;
}

export function shimCommandsForJob(extra: readonly string[] = [], pathEnv = ""): string[] {
  return blockedCommandsForJob(extra).filter((command) => {
    if ((NESTED_CLI_COMMANDS as readonly string[]).includes(command)) return false;
    return commandExistsOnPath(command, pathEnv);
  });
}

export function installBlockedCommandShims(
  shimsDir: string,
  extra: readonly string[] = [],
  leftoverDirs: string[] = [],
  pathEnv = "",
): string[] {
  mkdirSync(shimsDir, { recursive: true });
  const shims = shimCommandsForJob(extra, pathEnv);
  const keep = new Set<string>(shims);
  for (const dir of [shimsDir, ...leftoverDirs]) {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (dir === shimsDir && keep.has(name)) continue;
      const file = path.join(dir, name);
      try {
        const source = readFileSync(file, "utf8");
        if (source.includes(BLOCKED_COMMAND_MARKER)) unlinkSync(file);
      } catch {
        // Ignore unreadable leftovers from earlier jobs.
      }
    }
  }
  for (const command of shims) {
    writeShim(path.join(shimsDir, command), command);
  }
  return shims;
}

function writeShim(file: string, command: string): void {
  const source = `#!/usr/bin/env node
// ${BLOCKED_COMMAND_MARKER}
process.stderr.write(${JSON.stringify(
    `Viocode blocked ${command}. Agent work must stay inside this run. Use the CLI built-in subagent tools, and put findings in the reply.\n`,
  )});
process.exit(127);
`;
  writeFileSync(file, source, { mode: 0o755 });
  chmodSync(file, 0o755);
}
