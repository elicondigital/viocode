import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_PERMISSION_LEVEL, resolveStoredPermissionLevel, type PermissionLevel } from "@viocode/core";
import { expandUserPath, resolveAllowedFolders } from "./allowlist.js";

export interface RunnerFileConfig {
  server?: string;
  repo?: string;
  name?: string;
  token?: string;
  allow?: string[];
  permissions?: PermissionLevel;
  permissionsChosen?: boolean;
  autoUpdate?: boolean;
}

export function defaultRunnerConfigDir(home = process.env.HOME ?? ""): string {
  const configHome = process.env.XDG_CONFIG_HOME?.trim() || (home ? path.join(home, ".config") : "");
  return path.join(configHome, "viocode-runner");
}

export function loadRunnerConfig(configDir: string): RunnerFileConfig {
  const loaded: RunnerFileConfig = {};
  try {
    const raw = readFileSync(path.join(configDir, "config.json"), "utf8");
    const parsed = JSON.parse(raw) as {
      server?: unknown;
      repo?: unknown;
      name?: unknown;
      allow?: unknown;
      permissions?: unknown;
      permissionsChosen?: unknown;
      autoUpdate?: unknown;
    };
    if (typeof parsed.server === "string" && parsed.server.trim()) loaded.server = parsed.server.trim();
    if (typeof parsed.repo === "string" && parsed.repo.trim()) loaded.repo = parsed.repo.trim();
    if (typeof parsed.name === "string" && parsed.name.trim()) loaded.name = parsed.name.trim();
    if (Array.isArray(parsed.allow)) {
      loaded.allow = parsed.allow.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
    }
    if (typeof parsed.permissions === "string") loaded.permissions = resolveStoredPermissionLevel(parsed);
    if (parsed.permissionsChosen === true) loaded.permissionsChosen = true;
    if (typeof parsed.autoUpdate === "boolean") loaded.autoUpdate = parsed.autoUpdate;
  } catch {
    // Missing or unreadable config is handled by the caller.
  }
  try {
    const token = readFileSync(path.join(configDir, "token"), "utf8").trim();
    if (token) loaded.token = token;
  } catch {
    // Token is optional in local auth mode.
  }
  return loaded;
}

export function allowedFoldersFromConfig(config: RunnerFileConfig, extra: string[] = []): string[] {
  const folders = [...(config.allow ?? []), ...extra];
  if (folders.length === 0 && config.repo) folders.push(config.repo);
  return folders;
}

export function saveAllowedFolders(configDir: string, folders: string[]): string[] {
  mkdirSync(configDir, { recursive: true });
  const current = loadRunnerConfig(configDir);
  const nextAllow = uniquePaths([...folders]);
  const payload: Record<string, unknown> = {};
  if (current.server) payload.server = current.server;
  if (current.name) payload.name = current.name;
  payload.allow = nextAllow;
  payload.permissions = permissionLevelFromConfig(current);
  if (current.permissionsChosen) payload.permissionsChosen = true;
  if (typeof current.autoUpdate === "boolean") payload.autoUpdate = current.autoUpdate;
  writeFileSync(path.join(configDir, "config.json"), `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  return nextAllow;
}

export function permissionLevelFromConfig(config: RunnerFileConfig): PermissionLevel {
  return resolveStoredPermissionLevel(config);
}

export function autoUpdateFromConfig(config: RunnerFileConfig): boolean {
  return config.autoUpdate !== false;
}

export function savePermissionLevel(configDir: string, level: PermissionLevel): PermissionLevel {
  mkdirSync(configDir, { recursive: true });
  const current = loadRunnerConfig(configDir);
  const payload: Record<string, unknown> = {};
  if (current.server) payload.server = current.server;
  if (current.name) payload.name = current.name;
  if (current.repo) payload.repo = current.repo;
  payload.allow = current.allow ?? [];
  payload.permissions = level;
  payload.permissionsChosen = true;
  if (typeof current.autoUpdate === "boolean") payload.autoUpdate = current.autoUpdate;
  writeFileSync(path.join(configDir, "config.json"), `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  return level;
}

export function saveAutoUpdate(configDir: string, enabled: boolean): boolean {
  mkdirSync(configDir, { recursive: true });
  const current = loadRunnerConfig(configDir);
  const payload: Record<string, unknown> = {};
  if (current.server) payload.server = current.server;
  if (current.name) payload.name = current.name;
  if (current.repo) payload.repo = current.repo;
  payload.allow = current.allow ?? [];
  payload.permissions = permissionLevelFromConfig(current);
  if (current.permissionsChosen) payload.permissionsChosen = true;
  payload.autoUpdate = enabled;
  writeFileSync(path.join(configDir, "config.json"), `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  return enabled;
}

export function addAllowedFolder(configDir: string, folder: string): string[] {
  const current = loadRunnerConfig(configDir);
  const resolved = resolveAllowedFolders([folder]);
  if (resolved.length === 0) {
    throw new Error(`Folder does not exist or is not a directory: ${folder}`);
  }
  return saveAllowedFolders(configDir, [...allowedFoldersFromConfig(current), folder, ...resolved]);
}

function uniquePaths(values: string[]): string[] {
  const seen = new Set<string>();
  const next: string[] = [];
  for (const value of values) {
    const expanded = expandUserPath(value);
    if (!expanded || seen.has(expanded)) continue;
    seen.add(expanded);
    next.push(expanded);
  }
  return next;
}
