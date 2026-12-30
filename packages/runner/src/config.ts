import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_BLOCKED_COMMANDS,
  DEFAULT_PERMISSION_LEVEL,
  isReservedBlockedCommand,
  normalizeBlockedCommand,
  parseExtraBlockedCommands,
  resolveStoredPermissionLevel,
  type PermissionLevel,
} from "@viocode/core";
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
  blockedCommands?: string[];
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
      blockedCommands?: unknown;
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
    const blockedCommands = parseExtraBlockedCommands(parsed.blockedCommands);
    if (blockedCommands.length > 0) loaded.blockedCommands = blockedCommands;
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

export function extraBlockedCommandsFromConfig(config: RunnerFileConfig): string[] {
  return parseExtraBlockedCommands(config.blockedCommands ?? []);
}

export function saveAllowedFolders(configDir: string, folders: string[]): string[] {
  const current = loadRunnerConfig(configDir);
  const nextAllow = uniquePaths([...folders]);
  writeRunnerConfig(configDir, current, { allow: nextAllow });
  return nextAllow;
}

export function permissionLevelFromConfig(config: RunnerFileConfig): PermissionLevel {
  return resolveStoredPermissionLevel(config);
}

export function autoUpdateFromConfig(config: RunnerFileConfig): boolean {
  return config.autoUpdate !== false;
}

export function savePermissionLevel(configDir: string, level: PermissionLevel): PermissionLevel {
  const current = loadRunnerConfig(configDir);
  writeRunnerConfig(configDir, current, { permissions: level, permissionsChosen: true, repo: current.repo });
  return level;
}

export function saveAutoUpdate(configDir: string, enabled: boolean): boolean {
  const current = loadRunnerConfig(configDir);
  writeRunnerConfig(configDir, current, { autoUpdate: enabled, repo: current.repo });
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

export function addBlockedCommand(configDir: string, command: string): string[] {
  const normalized = normalizeBlockedCommand(command);
  if (!normalized) {
    throw new Error("Blocked commands must be a bare command name, such as zellij.");
  }
  if (isReservedBlockedCommand(normalized)) {
    throw new Error(`${normalized} is required for ordinary project work and cannot be blocked.`);
  }
  const current = loadRunnerConfig(configDir);
  const extras = extraBlockedCommandsFromConfig(current);
  if ((DEFAULT_BLOCKED_COMMANDS as readonly string[]).includes(normalized) || extras.includes(normalized)) {
    return extras;
  }
  const next = [...extras, normalized];
  writeRunnerConfig(configDir, current, { blockedCommands: next, repo: current.repo });
  return next;
}

export function removeBlockedCommand(configDir: string, command: string): string[] {
  const normalized = normalizeBlockedCommand(command);
  if (!normalized) {
    throw new Error("Blocked commands must be a bare command name, such as zellij.");
  }
  if ((DEFAULT_BLOCKED_COMMANDS as readonly string[]).includes(normalized)) {
    throw new Error(`${normalized} is blocked by default and cannot be removed.`);
  }
  const current = loadRunnerConfig(configDir);
  const next = extraBlockedCommandsFromConfig(current).filter((item) => item !== normalized);
  writeRunnerConfig(configDir, current, { blockedCommands: next, repo: current.repo });
  return next;
}

function writeRunnerConfig(configDir: string, current: RunnerFileConfig, patch: Partial<RunnerFileConfig>): void {
  mkdirSync(configDir, { recursive: true });
  const next: RunnerFileConfig = { ...current, ...patch };
  const payload: Record<string, unknown> = {};
  if (next.server) payload.server = next.server;
  if (next.name) payload.name = next.name;
  if (next.repo) payload.repo = next.repo;
  payload.allow = next.allow ?? [];
  if (patch.permissions) {
    payload.permissions = patch.permissions;
    payload.permissionsChosen = true;
  } else {
    payload.permissions = permissionLevelFromConfig(current);
    if (current.permissionsChosen) payload.permissionsChosen = true;
  }
  if (typeof next.autoUpdate === "boolean") payload.autoUpdate = next.autoUpdate;
  const blockedCommands = extraBlockedCommandsFromConfig(next);
  if (blockedCommands.length > 0) payload.blockedCommands = blockedCommands;
  writeFileSync(path.join(configDir, "config.json"), `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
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
