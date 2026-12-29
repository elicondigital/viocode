import { DEFAULT_PERMISSION_LEVEL, parsePermissionLevel, type PermissionLevel } from "@viocode/core";
import { resolveAllowedFolders } from "./allowlist.js";
import { defaultRunnerDataDir, scratchRoot } from "./scratch.js";

export interface RunnerRuntime {
  allowedFolders: string[];
  scratchRoot: string;
  dataDir: string;
  permissionMax: PermissionLevel;
}

export function createRunnerRuntime(options: {
  allowedFolders?: string[];
  dataDir?: string;
  permissionMax?: PermissionLevel | string;
} = {}): RunnerRuntime {
  const dataDir = options.dataDir ?? defaultRunnerDataDir();
  return {
    allowedFolders: resolveAllowedFolders(options.allowedFolders ?? []),
    dataDir,
    scratchRoot: scratchRoot(dataDir),
    permissionMax: parsePermissionLevel(options.permissionMax ?? DEFAULT_PERMISSION_LEVEL),
  };
}

export function reloadPermissionMax(runtime: RunnerRuntime, level: PermissionLevel | string | undefined): boolean {
  const next = parsePermissionLevel(level ?? DEFAULT_PERMISSION_LEVEL);
  const changed = runtime.permissionMax !== next;
  runtime.permissionMax = next;
  return changed;
}

export function reloadAllowedFolders(runtime: RunnerRuntime, folders: string[]): boolean {
  const next = resolveAllowedFolders(folders);
  const changed = next.length !== runtime.allowedFolders.length || next.some((folder, index) => folder !== runtime.allowedFolders[index]);
  runtime.allowedFolders = next;
  return changed;
}
