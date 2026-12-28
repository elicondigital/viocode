import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { planWorktree } from "../src/workspace.js";
import { addGitWorktree, removeGitWorktree } from "../src/worktree.js";
import { runProcessCheck, splitCommand } from "../src/checks.js";

const exec = promisify(execFile);

describe("planWorktree", () => {
  it("builds a branch and a worktree path from the card", () => {
    expect(planWorktree("crd_abcdef123456", "Hello, World!")).toEqual({
      branchName: "viocode/card-crd_abcdef123456",
      worktreePath: ".viocode/worktrees/crd_abcdef123456",
    });
  });
});

describe("git worktrees", () => {
  it("adds an isolated worktree on a new branch and removes it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "viocode-repo-"));
    try {
      await exec("git", ["init"], { cwd: root });
      await exec("git", ["config", "user.email", "test@example.com"], { cwd: root });
      await exec("git", ["config", "user.name", "Viocode Test"], { cwd: root });
      await writeFile(path.join(root, "README.md"), "hello\n");
      await exec("git", ["add", "README.md"], { cwd: root });
      await exec("git", ["commit", "-m", "init"], { cwd: root });
      const worktree = path.join(root, ".viocode", "worktrees", "crd_test");
      await addGitWorktree(root, "viocode/test-card", worktree);
      const branch = await exec("git", ["branch", "--show-current"], { cwd: worktree });
      expect(branch.stdout.trim()).toBe("viocode/test-card");
      await removeGitWorktree(root, worktree);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("runProcessCheck", () => {
  it("splits quoted arguments and runs a command without a shell", async () => {
    expect(splitCommand('node -e "process.exit(0)"')).toEqual({
      file: "node",
      args: ["-e", "process.exit(0)"],
    });
    const result = await runProcessCheck("node --version", process.cwd());
    expect(result.ok).toBe(true);
    expect(result.output.startsWith("v")).toBe(true);
  });
});
