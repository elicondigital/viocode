import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  addGitWorktree,
  evaluatePath,
  parseUnifiedDiff,
  removeGitWorktree,
  type Card,
  type GuardrailPolicy,
  type PathDecision,
  type ReviewFile,
} from "@viocode/core";

const exec = promisify(execFile);

export interface WorktreeStatus {
  repoRoot: string;
  worktreePath: string;
  branchName: string;
  changedFiles: string[];
}

export class WorktreeManager {
  constructor(private readonly worktreesDirName = ".viocode/worktrees") {}

  resolveWorktreePath(repoRoot: string, card: Card): string {
    if (path.isAbsolute(card.worktreePath)) return card.worktreePath;
    return path.join(repoRoot, card.worktreePath || path.join(this.worktreesDirName, card.id));
  }

  async isGitRepo(repoRoot: string): Promise<boolean> {
    try {
      const { stdout } = await exec("git", ["rev-parse", "--is-inside-work-tree"], { cwd: repoRoot });
      return stdout.trim() === "true";
    } catch {
      return false;
    }
  }

  async ensureWorktree(repoRoot: string, card: Card): Promise<string> {
    const worktreePath = this.resolveWorktreePath(repoRoot, card);
    if (existsSync(worktreePath)) return worktreePath;
    await mkdir(path.dirname(worktreePath), { recursive: true });
    try {
      await addGitWorktree(repoRoot, card.branchName, worktreePath);
    } catch (error) {
      if (existsSync(worktreePath)) return worktreePath;
      const message = error instanceof Error ? error.message : "git worktree add failed";
      if (message.includes("already exists")) {
        await exec("git", ["worktree", "add", worktreePath, card.branchName], { cwd: repoRoot });
        return worktreePath;
      }
      throw error;
    }
    return worktreePath;
  }

  async removeWorktree(repoRoot: string, card: Card): Promise<void> {
    const worktreePath = this.resolveWorktreePath(repoRoot, card);
    if (!existsSync(worktreePath)) return;
    await removeGitWorktree(repoRoot, worktreePath);
  }

  async changedFiles(worktreePath: string): Promise<string[]> {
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

  async reviewBase(worktreePath: string): Promise<string | null> {
    const branchPoint = await this.worktreeBranchPoint(worktreePath);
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

  private async worktreeBranchPoint(worktreePath: string): Promise<string | null> {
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

  async commitsAhead(worktreePath: string): Promise<number> {
    const base = await this.reviewBase(worktreePath);
    if (!base) return 0;
    try {
      const { stdout } = await exec("git", ["rev-list", "--count", `${base}..HEAD`], { cwd: worktreePath });
      return Number(stdout.trim()) || 0;
    } catch {
      return 0;
    }
  }

  async diff(worktreePath: string): Promise<{ files: ReviewFile[]; unified: string }> {
    await exec("git", ["add", "-N", "."], { cwd: worktreePath }).catch(() => undefined);
    const base = await this.reviewBase(worktreePath);
    const { stdout } = await exec("git", ["diff", base ?? "HEAD"], { cwd: worktreePath, maxBuffer: 8_000_000 });
    let unified = stdout;
    const untracked = await this.untrackedFiles(worktreePath);
    for (const file of untracked) {
      const absolute = path.join(worktreePath, file);
      const body = await readFile(absolute, "utf8").catch(() => "");
      const lines = body.split(/\r?\n/);
      unified += `diff --git a/${file} b/${file}\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${Math.max(lines.length, 1)} @@\n`;
      for (const line of lines) unified += `+${line}\n`;
    }
    return { files: parseUnifiedDiff(unified), unified };
  }

  evaluateChanges(policy: GuardrailPolicy, files: string[]): PathDecision[] {
    return files.map((file) => evaluatePath(policy, file));
  }

  async writeDemoChange(worktreePath: string, card: Card): Promise<string> {
    const relative = path.posix.join("src", "viocode-mock.ts");
    const absolute = path.join(worktreePath, relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    const previous = existsSync(absolute) ? await readFile(absolute, "utf8") : "export const status = \"todo\";\n";
    await writeFile(absolute, `${previous.trimEnd()}\nexport const card = ${JSON.stringify(card.title)};\n`);
    return relative;
  }

  private async untrackedFiles(worktreePath: string): Promise<string[]> {
    const { stdout } = await exec("git", ["ls-files", "--others", "--exclude-standard"], { cwd: worktreePath });
    return stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }
}

export async function attachLocalRepo(repoPath: string): Promise<string> {
  const resolved = path.resolve(repoPath);
  if (!existsSync(resolved)) throw new Error("Repository path does not exist.");
  const manager = new WorktreeManager();
  if (!(await manager.isGitRepo(resolved))) throw new Error("Path is not a git repository.");
  return resolved;
}
