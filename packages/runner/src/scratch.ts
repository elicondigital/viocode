import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export function defaultRunnerDataDir(home = homedir()): string {
  const dataHome = process.env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share");
  return path.join(dataHome, "viocode-runner");
}

export function scratchRoot(dataDir = defaultRunnerDataDir()): string {
  const root = path.join(dataDir, "scratch");
  mkdirSync(root, { recursive: true });
  return root;
}

export function jobScratchDir(jobId: string, dataDir = defaultRunnerDataDir()): string {
  const safe = jobId.replace(/[^A-Za-z0-9._-]/g, "_") || "job";
  const dir = path.join(scratchRoot(dataDir), safe);
  mkdirSync(dir, { recursive: true });
  return dir;
}
