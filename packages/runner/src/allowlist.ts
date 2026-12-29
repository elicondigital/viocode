import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { RunnerPathInspection } from "@viocode/core";

export function expandUserPath(value: string, home = homedir()): string {
  const trimmed = value.trim();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/")) return path.join(home, trimmed.slice(2));
  return trimmed;
}

export function resolveExistingPath(value: string, home = homedir()): string | null {
  const expanded = expandUserPath(value, home);
  const absolute = path.isAbsolute(expanded) ? expanded : path.resolve(expanded);
  if (!existsSync(absolute)) return null;
  try {
    return realpathSync(absolute);
  } catch {
    return null;
  }
}

export function isInsideFolder(targetReal: string, folderReal: string): boolean {
  if (targetReal === folderReal) return true;
  const prefix = folderReal.endsWith(path.sep) ? folderReal : `${folderReal}${path.sep}`;
  return targetReal.startsWith(prefix);
}

export function resolveAllowedFolders(folders: string[], home = homedir()): string[] {
  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const folder of folders) {
    const real = resolveExistingPath(folder, home);
    if (!real || seen.has(real)) continue;
    try {
      if (!statSync(real).isDirectory()) continue;
    } catch {
      continue;
    }
    seen.add(real);
    resolved.push(real);
  }
  return resolved;
}

export function pathIsAllowed(targetPath: string, allowedFolders: string[], extraRoots: string[] = [], home = homedir()): boolean {
  const realTarget = resolveExistingPath(targetPath, home);
  if (!realTarget) return false;
  const roots = [...resolveAllowedFolders(allowedFolders, home), ...resolveAllowedFolders(extraRoots, home)];
  return roots.some((root) => isInsideFolder(realTarget, root));
}

export function inspectPath(
  requested: string,
  allowedFolders: string[],
  extraRoots: string[] = [],
  home = homedir(),
): RunnerPathInspection {
  const trimmed = requested.trim();
  if (!trimmed) {
    return {
      path: requested,
      resolvedPath: null,
      exists: false,
      isDirectory: false,
      isGitRepo: false,
      allowed: false,
      message: "Enter a folder path on this computer.",
    };
  }
  const expanded = expandUserPath(trimmed, home);
  const absolute = path.isAbsolute(expanded) ? expanded : path.resolve(expanded);
  if (!existsSync(absolute)) {
    return {
      path: trimmed,
      resolvedPath: null,
      exists: false,
      isDirectory: false,
      isGitRepo: false,
      allowed: false,
      message: `That folder does not exist on this computer: ${trimmed}`,
    };
  }
  let resolved: string;
  try {
    resolved = realpathSync(absolute);
  } catch {
    return {
      path: trimmed,
      resolvedPath: null,
      exists: true,
      isDirectory: false,
      isGitRepo: false,
      allowed: false,
      message: `Could not resolve that folder on this computer: ${trimmed}`,
    };
  }
  let isDirectory = false;
  try {
    isDirectory = statSync(resolved).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) {
    return {
      path: trimmed,
      resolvedPath: resolved,
      exists: true,
      isDirectory: false,
      isGitRepo: false,
      allowed: false,
      message: `That path is not a folder on this computer: ${trimmed}`,
    };
  }
  const allowed = pathIsAllowed(resolved, allowedFolders, extraRoots, home);
  const gitDir = path.join(resolved, ".git");
  const isGitRepo = existsSync(gitDir);
  if (!allowed) {
    return {
      path: trimmed,
      resolvedPath: resolved,
      exists: true,
      isDirectory: true,
      isGitRepo,
      allowed: false,
      message: `That folder is outside the directories this runner is allowed to use. Add it with the installer or viocode-runner allow.`,
    };
  }
  return {
    path: trimmed,
    resolvedPath: resolved,
    exists: true,
    isDirectory: true,
    isGitRepo,
    allowed: true,
    message: null,
  };
}
