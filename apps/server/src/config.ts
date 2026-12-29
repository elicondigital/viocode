import { existsSync } from "node:fs";
import path from "node:path";
import { loadHostedRuntime, type HostedRuntime } from "./hosted.js";

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  repoRoot: string | null;
  materializeWorktrees: boolean;
  databaseUrl: string | null;
  qdrantUrl: string | null;
  authMode: "local" | "required";
  hosted: HostedRuntime;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = Number(env.VIOCODE_PORT ?? 8787);
  const hosted = loadHostedRuntime(env);
  return {
    host: env.VIOCODE_HOST ?? "127.0.0.1",
    port: Number.isFinite(port) && port > 0 ? port : 8787,
    dataDir: env.VIOCODE_DATA_DIR ?? path.join(process.cwd(), "data"),
    repoRoot: env.VIOCODE_REPO_ROOT?.trim() || null,
    materializeWorktrees: hosted.hosted ? false : env.VIOCODE_MATERIALIZE_WORKTREES !== "0",
    databaseUrl: env.DATABASE_URL?.trim() || null,
    qdrantUrl: env.QDRANT_URL?.trim() || null,
    authMode: hosted.hosted || env.VIOCODE_AUTH_MODE === "required" ? "required" : "local",
    hosted,
  };
}

export function findRepoRoot(start: string): string {
  let dir = path.resolve(start);
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(path.join(dir, "guardrails.example.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(start);
}
