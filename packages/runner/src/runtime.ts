import { resolveAllowedFolders } from "./allowlist.js";
import { defaultRunnerDataDir, scratchRoot } from "./scratch.js";

export interface RunnerRuntime {
  allowedFolders: string[];
  scratchRoot: string;
  dataDir: string;
}

export function createRunnerRuntime(options: {
  allowedFolders?: string[];
  dataDir?: string;
} = {}): RunnerRuntime {
  const dataDir = options.dataDir ?? defaultRunnerDataDir();
  return {
    allowedFolders: resolveAllowedFolders(options.allowedFolders ?? []),
    dataDir,
    scratchRoot: scratchRoot(dataDir),
  };
}

export function reloadAllowedFolders(runtime: RunnerRuntime, folders: string[]): boolean {
  const next = resolveAllowedFolders(folders);
  const changed = next.length !== runtime.allowedFolders.length || next.some((folder, index) => folder !== runtime.allowedFolders[index]);
  runtime.allowedFolders = next;
  return changed;
}
