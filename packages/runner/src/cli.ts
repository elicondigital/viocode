#!/usr/bin/env node
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_BLOCKED_COMMANDS, isPermissionLevel, PERMISSION_LEVELS, describePermissionLevel, RUNNER_VERSION } from "@viocode/core";
import {
  addAllowedFolder,
  addBlockedCommand,
  allowedFoldersFromConfig,
  autoUpdateFromConfig,
  defaultRunnerConfigDir,
  extraBlockedCommandsFromConfig,
  loadRunnerConfig,
  permissionLevelFromConfig,
  removeBlockedCommand,
  saveAutoUpdate,
  savePermissionLevel,
} from "./config.js";
import { detectClis, formatDetection } from "./detect.js";
import { startRunnerConnection } from "./connect.js";
import { applyUserToolPath } from "./paths.js";
import {
  applyRunnerUpdate,
  defaultInstallDir,
  installedRunnerPath,
  installDirFromRunner,
  restartInstalledRunnerService,
  RUNNER_UPDATE_RESTART_EXIT,
} from "./update.js";

export const RUNNER_AUTH_REJECTED_EXIT = 78;

interface ParsedArgs {
  command: string | null;
  server?: string;
  token?: string;
  repo?: string;
  allow: string[];
  name?: string;
  configDir?: string;
  folder?: string;
  level?: string;
  disable?: boolean;
  enable?: boolean;
  blockAction?: string;
  blockCommand?: string;
  help: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const args = [...argv];
  const parsed: ParsedArgs = { command: null, help: false, allow: [] };
  if (args[0] && !args[0].startsWith("-")) parsed.command = args.shift() ?? null;
  while (args.length > 0) {
    const flag = args.shift();
    if (!flag) break;
    if (flag === "--help" || flag === "-h") {
      parsed.help = true;
      continue;
    }
    if (flag === "--disable") {
      parsed.disable = true;
      continue;
    }
    if (flag === "--enable") {
      parsed.enable = true;
      continue;
    }
    if (parsed.command === "allow" && !flag.startsWith("-")) {
      parsed.folder = flag;
      continue;
    }
    if (parsed.command === "permissions" && !flag.startsWith("-")) {
      parsed.level = flag;
      continue;
    }
    if (parsed.command === "block" && !flag.startsWith("-")) {
      if (!parsed.blockAction && (flag === "add" || flag === "remove")) {
        parsed.blockAction = flag;
        continue;
      }
      parsed.blockCommand = flag;
      continue;
    }
    const value = args.shift();
    if (flag === "--server") parsed.server = value;
    else if (flag === "--token") parsed.token = value;
    else if (flag === "--repo") parsed.repo = value;
    else if (flag === "--allow") {
      if (value) parsed.allow.push(value);
    } else if (flag === "--name") parsed.name = value;
    else if (flag === "--config-dir") parsed.configDir = value;
    else throw new Error(`Unknown flag: ${flag}`);
  }
  return parsed;
}

function printHelp(): void {
  console.log(`viocode-runner

Usage:
  viocode-runner detect
  viocode-runner connect --server <http(s)-or-ws(s)-url> [--token <bearer-token>] [--allow <folder>] [--name <runner-label>]
  viocode-runner connect --config-dir <dir>
  viocode-runner allow [<folder>] [--config-dir <dir>]
  viocode-runner permissions [<read|workspace|full>] [--config-dir <dir>]
  viocode-runner block [--config-dir <dir>]
  viocode-runner block add <command> [--config-dir <dir>]
  viocode-runner block remove <command> [--config-dir <dir>]
  viocode-runner update [--disable|--enable] [--config-dir <dir>]
  viocode-runner version

The runner opens an outbound WebSocket to the Viocode control plane.
Local Claude Code, Codex, and OpenCode subscriptions stay on this machine.
Allowed folders default to ~/Projects. The server cannot make the runner work outside those folders.
The default permission maximum is full. The stricter workspace level stays available locally.
The server may request less and cannot grant more.
Agent jobs keep work inside Viocode. Default blocked commands are hc, herdr, tmux, screen, and nested claude, codex, or opencode launches.
Add another blocked command with viocode-runner block add <command>.
`);
}

export function isDirectRun(metaUrl: string, argv1: string | undefined): boolean {
  if (!argv1) return false;
  try {
    if (metaUrl === pathToFileURL(path.resolve(argv1)).href) return true;
  } catch {
    // Fall through to the filename check used by the bundled runner.
  }
  return /(?:cli\.(?:ts|js)|viocode-runner\.mjs)$/.test(argv1);
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  applyUserToolPath();
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Invalid arguments.");
    printHelp();
    return 1;
  }
  if (parsed.help || !parsed.command) {
    printHelp();
    return parsed.help ? 0 : 1;
  }
  if (parsed.command === "version") {
    console.log(RUNNER_VERSION);
    return 0;
  }
  if (parsed.command === "update") {
    const configDir = parsed.configDir ?? defaultRunnerConfigDir(process.env.HOME ?? "");
    const stored = loadRunnerConfig(configDir);
    if (parsed.disable) {
      saveAutoUpdate(configDir, false);
      console.log("Automatic runner updates are off. Run viocode-runner update --enable to turn them back on.");
      return 0;
    }
    if (parsed.enable) {
      saveAutoUpdate(configDir, true);
      console.log("Automatic runner updates are on.");
    }
    const runnerPath = installedRunnerPath() ?? path.join(defaultInstallDir(), "viocode-runner.mjs");
    const installDir = installDirFromRunner(runnerPath);
    const server = stored.server ?? process.env.VIOCODE_CONTROL_PLANE_URL ?? "http://127.0.0.1:8787";
    try {
      const result = await applyRunnerUpdate({ server, installDir, allowRejected: true });
      console.log(result.message);
      if (result.updated) {
        if (restartInstalledRunnerService()) {
          console.log("Restarted the background runner onto the new build.");
        } else {
          console.log("Restart the background runner so the new bundle starts.");
        }
        console.log(`If the new runner fails to start, restore ${path.join(installDir, "viocode-runner.mjs.prev")}.`);
      }
      if (!parsed.enable && !autoUpdateFromConfig(loadRunnerConfig(configDir))) {
        console.log("Automatic updates stay off.");
      }
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Could not update the runner.");
      return 1;
    }
  }
  if (parsed.command === "detect") {
    const clis = await detectClis();
    console.log(formatDetection(clis));
    return 0;
  }
  if (parsed.command === "allow") {
    const configDir = parsed.configDir ?? defaultRunnerConfigDir(process.env.HOME ?? "");
    const stored = loadRunnerConfig(configDir);
    if (!parsed.folder) {
      const folders = allowedFoldersFromConfig(stored);
      if (folders.length === 0) console.log("No allowed folders are configured. Default is ~/Projects after install.");
      else for (const folder of folders) console.log(folder);
      return 0;
    }
    try {
      const next = addAllowedFolder(configDir, parsed.folder);
      console.log(`Allowed folders:\n${next.map((item) => `  ${item}`).join("\n")}`);
      console.log("The running runner picks up the new folder automatically.");
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Could not add that folder.");
      return 1;
    }
  }
  if (parsed.command === "permissions") {
    const configDir = parsed.configDir ?? defaultRunnerConfigDir(process.env.HOME ?? "");
    const stored = loadRunnerConfig(configDir);
    const current = permissionLevelFromConfig(stored);
    if (!parsed.level) {
      console.log(`Permission maximum: ${current}`);
      console.log(describePermissionLevel(current));
      console.log(`Change it with: viocode-runner permissions <${PERMISSION_LEVELS.join("|")}>`);
      console.log("The running runner picks up the new maximum automatically.");
      return 0;
    }
    if (!isPermissionLevel(parsed.level)) {
      console.error(`Permission level must be one of: ${PERMISSION_LEVELS.join(", ")}.`);
      return 1;
    }
    const next = savePermissionLevel(configDir, parsed.level);
    console.log(`Permission maximum: ${next}`);
    console.log(describePermissionLevel(next));
    console.log("The running runner picks up the new maximum automatically.");
    return 0;
  }
  if (parsed.command === "block") {
    const configDir = parsed.configDir ?? defaultRunnerConfigDir(process.env.HOME ?? "");
    const stored = loadRunnerConfig(configDir);
    if (!parsed.blockAction) {
      const extras = extraBlockedCommandsFromConfig(stored);
      console.log(`Default blocked commands: ${DEFAULT_BLOCKED_COMMANDS.join(", ")}`);
      console.log(extras.length > 0 ? `Extra blocked commands: ${extras.join(", ")}` : "Extra blocked commands: (none)");
      console.log("Add one with: viocode-runner block add <command>");
      console.log("The running runner picks up blocked-command changes automatically.");
      return 0;
    }
    if (!parsed.blockCommand) {
      console.error("Pass a command name, for example: viocode-runner block add zellij");
      return 1;
    }
    try {
      const extras =
        parsed.blockAction === "remove"
          ? removeBlockedCommand(configDir, parsed.blockCommand)
          : addBlockedCommand(configDir, parsed.blockCommand);
      console.log(`Default blocked commands: ${DEFAULT_BLOCKED_COMMANDS.join(", ")}`);
      console.log(extras.length > 0 ? `Extra blocked commands: ${extras.join(", ")}` : "Extra blocked commands: (none)");
      console.log("The running runner picks up blocked-command changes automatically.");
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Could not update blocked commands.");
      return 1;
    }
  }
  if (parsed.command === "connect") {
    const stored = parsed.configDir ? loadRunnerConfig(parsed.configDir) : {};
    const server = parsed.server ?? stored.server ?? process.env.VIOCODE_CONTROL_PLANE_URL ?? "http://127.0.0.1:8787";
    const token = parsed.token ?? stored.token ?? process.env.VIOCODE_RUNNER_TOKEN;
    const name = parsed.name ?? stored.name;
    const allowedFolders = allowedFoldersFromConfig(stored, [...parsed.allow, ...(parsed.repo ? [parsed.repo] : [])]);
    if (parsed.configDir && !parsed.server && !stored.server) {
      console.error(`No server URL found in ${parsed.configDir}. Re-run the install command from Settings.`);
      return 1;
    }
    if (stored.repo && (!stored.allow || stored.allow.length === 0)) {
      console.error("This runner config still pins a single repository. Re-run the install command from Settings to set allowed folders.");
    }
    return await new Promise((resolve) => {
      const connection = startRunnerConnection({
        server,
        token,
        allowedFolders,
        name,
        configDir: parsed.configDir,
        onAuthRejected: () => {
          connection.close();
          resolve(RUNNER_AUTH_REJECTED_EXIT);
        },
        onUpdated: () => {
          connection.close();
          resolve(RUNNER_UPDATE_RESTART_EXIT);
          process.exit(RUNNER_UPDATE_RESTART_EXIT);
        },
      });
      const shutdown = () => {
        connection.close();
        resolve(0);
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    });
  }
  console.error(`Unknown command: ${parsed.command}`);
  printHelp();
  return 1;
}

if (isDirectRun(import.meta.url, process.argv[1])) {
  void main().then((code) => {
    if (code !== 0) process.exit(code);
  });
}
