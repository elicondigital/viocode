import { readFileSync } from "node:fs";
import path from "node:path";

export interface RunnerFileConfig {
  server?: string;
  repo?: string;
  name?: string;
  token?: string;
}

export function defaultRunnerConfigDir(home = process.env.HOME ?? ""): string {
  const configHome = process.env.XDG_CONFIG_HOME?.trim() || (home ? path.join(home, ".config") : "");
  return path.join(configHome, "viocode-runner");
}

export function loadRunnerConfig(configDir: string): RunnerFileConfig {
  const loaded: RunnerFileConfig = {};
  try {
    const raw = readFileSync(path.join(configDir, "config.json"), "utf8");
    const parsed = JSON.parse(raw) as { server?: unknown; repo?: unknown; name?: unknown };
    if (typeof parsed.server === "string" && parsed.server.trim()) loaded.server = parsed.server.trim();
    if (typeof parsed.repo === "string" && parsed.repo.trim()) loaded.repo = parsed.repo.trim();
    if (typeof parsed.name === "string" && parsed.name.trim()) loaded.name = parsed.name.trim();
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
