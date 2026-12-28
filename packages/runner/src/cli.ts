#!/usr/bin/env node
import { detectClis, formatDetection } from "./detect.js";
import { startRunnerConnection } from "./connect.js";

interface ParsedArgs {
  command: string | null;
  server?: string;
  token?: string;
  repo?: string;
  name?: string;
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
    else throw new Error(`Unknown flag: ${flag}`);
  }
  return parsed;
}

function printHelp(): void {
  console.log(`viocode-runner

Usage:
  viocode-runner detect
  viocode-runner connect --server <http(s)-or-ws(s)-url> [--token <bearer-token>] [--repo <local-repo-path>] [--name <runner-label>]

The runner opens an outbound WebSocket to the Viocode control plane.
Local Claude Code, Codex, and OpenCode subscriptions stay on this machine.
`);
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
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
    const server = parsed.server ?? process.env.VIOCODE_CONTROL_PLANE_URL ?? "http://127.0.0.1:8787";
    const token = parsed.token ?? process.env.VIOCODE_RUNNER_TOKEN;
    return await new Promise((resolve) => {
      const connection = startRunnerConnection({
        server,
        token,
        repos: parsed.repo ? [parsed.repo] : [],
        name: parsed.name,
        onAuthRejected: () => {
          connection.close();
          resolve(1);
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

const invokedDirectly = process.argv[1] && /cli\.(ts|js)$/.test(process.argv[1]);
if (invokedDirectly) {
  void main().then((code) => {
    if (code !== 0) process.exit(code);
  });
}
