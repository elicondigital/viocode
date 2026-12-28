import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, join } from "node:path";
import type { RunnerCliDetection } from "@viocode/core";

export async function commandOnPath(command: string, pathEnv = process.env.PATH ?? ""): Promise<boolean> {
  const suffixes = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    for (const suffix of suffixes) {
      try {
        await access(join(dir, `${command}${suffix}`), constants.X_OK);
        return true;
      } catch {
        continue;
      }
    }
  }
  return false;
}

export async function detectClis(pathEnv = process.env.PATH ?? ""): Promise<RunnerCliDetection> {
  const [claude, codex, opencode, git] = await Promise.all([
    commandOnPath("claude", pathEnv),
    commandOnPath("codex", pathEnv),
    commandOnPath("opencode", pathEnv),
    commandOnPath("git", pathEnv),
  ]);
  return { claude, codex, opencode, git };
}

export function formatDetection(clis: RunnerCliDetection): string {
  return [
    `claude: ${clis.claude ? "yes" : "no"}`,
    `codex: ${clis.codex ? "yes" : "no"}`,
    `opencode: ${clis.opencode ? "yes" : "no"}`,
    `git: ${clis.git ? "yes" : "no"}`,
  ].join("\n");
}
