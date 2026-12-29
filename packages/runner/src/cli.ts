#!/usr/bin/env node
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadRunnerConfig } from "./config.js";
import { detectClis, formatDetection } from "./detect.js";
import { startRunnerConnection } from "./connect.js";
import { applyUserToolPath } from "./paths.js";

export const RUNNER_AUTH_REJECTED_EXIT = 78;

interface ParsedArgs {
  command: string | null;
  server?: string;
  token?: string;
  repo?: string;
  name?: string;
  configDir?: string;
  help: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const args = [...argv];
  const parsed: ParsedArgs = { command: null, help: false };
  if (args[0] && !args[0].startsWith("-")) parsed.command = args.shift() ?? null;
  while (args.length > 0) {
    const flag = args.shift();
    if (!flag) break;
    if (flag === "--help" || flag === "-h") {
      parsed.help = true;
      continue;
    }
    const value = args.shift();
    if (flag === "--server") parsed.server = value;
    else if (flag === "--token") parsed.token = value;
    else if (flag === "--repo") parsed.repo = value;
    else if (flag === "--name") parsed.name = value;
    else if (flag === "--config-dir") parsed.configDir = value;
    else throw new Error(`Unknown flag: ${flag}`);
  }
  return parsed;
}

function printHelp(): void {
  console.log(`viocode-runner

Usage:
  viocode-runner detect
  viocode-runner connect --server <http(s)-or-ws(s)-url> [--token <bearer-token>] [--repo <local-repo-path>] [--name <runner-label>]
  viocode-runner connect --config-dir <dir>

The runner opens an outbound WebSocket to the Viocode control plane.
Local Claude Code, Codex, and OpenCode subscriptions stay on this machine.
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
  if (parsed.command === "detect") {
    const clis = await detectClis();
    console.log(formatDetection(clis));
    return 0;
  }
  if (parsed.command === "connect") {
    const stored = parsed.configDir ? loadRunnerConfig(parsed.configDir) : {};
    const server = parsed.server ?? stored.server ?? process.env.VIOCODE_CONTROL_PLANE_URL ?? "http://127.0.0.1:8787";
    const token = parsed.token ?? stored.token ?? process.env.VIOCODE_RUNNER_TOKEN;
    const repo = parsed.repo ?? stored.repo;
    const name = parsed.name ?? stored.name;
    if (parsed.configDir && !parsed.server && !stored.server) {
      console.error(`No server URL found in ${parsed.configDir}. Re-run the install command from Settings.`);
      return 1;
    }
    return await new Promise((resolve) => {
      const connection = startRunnerConnection({
        server,
        token,
        repos: repo ? [repo] : [],
        name,
        onAuthRejected: () => {
          connection.close();
          resolve(RUNNER_AUTH_REJECTED_EXIT);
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
