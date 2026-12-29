import { DEFAULT_PERMISSION_LEVEL, resolveStoredPermissionLevel, type PermissionLevel } from "@viocode/core";
import { resolveAllowedFolders } from "./allowlist.js";
import { defaultRunnerDataDir, scratchRoot } from "./scratch.js";

export interface RunnerRuntime {
  allowedFolders: string[];
  scratchRoot: string;
  dataDir: string;
  permissionMax: PermissionLevel;
  activeJobs: number;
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
    permissionMax: resolveStoredPermissionLevel({ permissions: options.permissionMax ?? DEFAULT_PERMISSION_LEVEL, permissionsChosen: true }),
    activeJobs: 0,
  };
}

export function reloadPermissionMax(runtime: RunnerRuntime, level: PermissionLevel | string | undefined): boolean {
  const next = resolveStoredPermissionLevel({ permissions: level ?? DEFAULT_PERMISSION_LEVEL, permissionsChosen: true });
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
