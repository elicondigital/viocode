import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { addGitWorktree, parseUnifiedDiff, type ReviewFile } from "@viocode/core";

const exec = promisify(execFile);

export function resolveWorktreePath(repoRoot: string, worktreePath: string | null, cardId: string | null): string {
  if (worktreePath && path.isAbsolute(worktreePath)) return worktreePath;
  if (worktreePath) return path.join(repoRoot, worktreePath);
  if (cardId) return path.join(repoRoot, ".viocode", "worktrees", cardId);
  return repoRoot;
}

export async function isGitRepo(repoRoot: string): Promise<boolean> {
  try {
    const { stdout } = await exec("git", ["rev-parse", "--is-inside-work-tree"], { cwd: repoRoot });
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

export async function ensureWorktree(repoRoot: string, branchName: string, worktreePath: string): Promise<string> {
  if (existsSync(worktreePath)) return worktreePath;
  await mkdir(path.dirname(worktreePath), { recursive: true });
  try {
    await addGitWorktree(repoRoot, branchName, worktreePath);
  } catch (error) {
    if (existsSync(worktreePath)) return worktreePath;
    const message = error instanceof Error ? error.message : "git worktree add failed";
    if (message.includes("already exists")) {
      await exec("git", ["worktree", "add", worktreePath, branchName], { cwd: repoRoot });
      return worktreePath;
    }
    throw error;
  }
  return worktreePath;
}

export async function changedFiles(worktreePath: string): Promise<string[]> {
  const { stdout } = await exec("git", ["status", "--porcelain", "-uall"], { cwd: worktreePath });
  const files: string[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    const raw = line.slice(3).trim();
    const renamed = raw.split(" -> ");
    const file = renamed[renamed.length - 1] ?? raw;
    if (file) files.push(file.replace(/\\/g, "/"));
  }
  return files;
}

export async function reviewBase(worktreePath: string): Promise<string | null> {
  const branchPoint = await worktreeBranchPoint(worktreePath);
  if (branchPoint) return branchPoint;
  for (const ref of ["main", "master", "origin/HEAD", "origin/main", "origin/master"]) {
    try {
      const { stdout } = await exec("git", ["merge-base", "HEAD", ref], { cwd: worktreePath });
      if (stdout.trim()) return stdout.trim();
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

async function worktreeBranchPoint(worktreePath: string): Promise<string | null> {
  try {
    const { stdout } = await exec("git", ["worktree", "list", "--porcelain"], { cwd: worktreePath });
    const blocks = stdout.split("\n\n");
    for (const block of blocks) {
      const branch = /(?:^|\n)branch refs\/heads\/(.+)/.exec(block)?.[1]?.trim();
      if (!branch || branch.startsWith("viocode/card-")) continue;
      const merge = await exec("git", ["merge-base", "HEAD", branch], { cwd: worktreePath });
      if (merge.stdout.trim()) return merge.stdout.trim();
    }
  } catch {
    return null;
  }
  return null;
}

export async function commitsAhead(worktreePath: string): Promise<number> {
  const base = await reviewBase(worktreePath);
  if (!base) return 0;
  try {
    const { stdout } = await exec("git", ["rev-list", "--count", `${base}..HEAD`], { cwd: worktreePath });
    return Number(stdout.trim()) || 0;
  } catch {
    return 0;
  }
}

export async function unifiedDiff(worktreePath: string): Promise<{ files: ReviewFile[]; unified: string }> {
  await exec("git", ["add", "-N", "."], { cwd: worktreePath }).catch(() => undefined);
  const base = await reviewBase(worktreePath);
  const { stdout } = await exec("git", ["diff", base ?? "HEAD"], { cwd: worktreePath, maxBuffer: 8_000_000 });
  let unified = stdout;
  const untracked = await untrackedFiles(worktreePath);
  for (const file of untracked) {
    const absolute = path.join(worktreePath, file);
    const body = await readFile(absolute, "utf8").catch(() => "");
    const lines = body.split(/\r?\n/);
    unified += `diff --git a/${file} b/${file}\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${Math.max(lines.length, 1)} @@\n`;
    for (const line of lines) unified += `+${line}\n`;
  }
  return { files: parseUnifiedDiff(unified), unified };
}

async function untrackedFiles(worktreePath: string): Promise<string[]> {
  const { stdout } = await exec("git", ["ls-files", "--others", "--exclude-standard"], { cwd: worktreePath });
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
