import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { resolveAllowedFolders } from "./allowlist.js";

const SKIP = new Set([".git", "node_modules", ".viocode", "dist", "build", ".next", "coverage"]);

export function discoverGitRepos(allowedFolders: string[], maxDepth = 3, limit = 80): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const root of resolveAllowedFolders(allowedFolders)) {
    walk(root, 0, maxDepth, found, seen, limit);
    if (found.length >= limit) break;
  }
  return found;
}

function walk(dir: string, depth: number, maxDepth: number, found: string[], seen: Set<string>, limit: number): void {
  if (found.length >= limit || depth > maxDepth) return;
  if (existsSync(path.join(dir, ".git"))) {
    if (!seen.has(dir)) {
      seen.add(dir);
      found.push(dir);
    }
    return;
  }
  if (depth === maxDepth) return;
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (SKIP.has(name) || name.startsWith(".")) continue;
    const child = path.join(dir, name);
    try {
      if (!statSync(child).isDirectory()) continue;
    } catch {
      continue;
    }
    walk(child, depth + 1, maxDepth, found, seen, limit);
    if (found.length >= limit) return;
  }
}
