import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function addGitWorktree(
  repoRoot: string,
  branchName: string,
  worktreePath: string,
): Promise<void> {
  await mkdir(dirname(worktreePath), { recursive: true });
  await exec("git", ["worktree", "add", "-b", branchName, worktreePath], { cwd: repoRoot });
}

export async function removeGitWorktree(repoRoot: string, worktreePath: string): Promise<void> {
  await exec("git", ["worktree", "remove", "--force", worktreePath], { cwd: repoRoot });
}
