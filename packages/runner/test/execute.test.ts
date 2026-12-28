import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { RunnerClientMessage, RunnerServerMessage } from "@viocode/core";
import { executeDiff, executeJob } from "../src/execute.js";

const exec = promisify(execFile);
const tempDirs: string[] = [];

type ExecuteJobMessage = Extract<RunnerServerMessage, { type: "runner:execute" }>;
type DiffJobMessage = Extract<RunnerServerMessage, { type: "runner:diff" }>;

afterEach(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

async function initRepo(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "viocode-runner-exec-"));
  tempDirs.push(root);
  await exec("git", ["init"], { cwd: root });
  await exec("git", ["config", "user.email", "test@example.com"], { cwd: root });
  await exec("git", ["config", "user.name", "Viocode Test"], { cwd: root });
  await writeFile(path.join(root, "README.md"), "hello\n");
  await exec("git", ["add", "."], { cwd: root });
  await exec("git", ["commit", "-m", "init"], { cwd: root });
  return root;
}

async function installFakeClaude(): Promise<string> {
  const bin = await mkdtemp(path.join(tmpdir(), "viocode-runner-bin-"));
  tempDirs.push(bin);
  const script = path.join(bin, "claude");
  await writeFile(
    script,
    `#!/usr/bin/env node
process.stdout.write("cwd:" + process.cwd() + "\\n");
`,
  );
  await chmod(script, 0o755);
  return bin;
}

function executeMessage(overrides: Partial<ExecuteJobMessage> = {}): ExecuteJobMessage {
  return {
    type: "runner:execute",
    jobId: "job_test",
    runId: "run_test",
    roomId: "room_test",
    cardId: null,
    adapterId: "cli-claude",
    command: "claude",
    prompt: "hello",
    repoPath: "/app",
    branchName: null,
    worktreePath: null,
    ...overrides,
  };
}

describe("runner execute cwd fallback", () => {
  it("falls back to attachedRepos[0] when job.repoPath does not exist", async () => {
    const previousPath = process.env.PATH ?? "";
    const bin = await installFakeClaude();
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    const gitRoot = await initRepo();
    const messages: RunnerClientMessage[] = [];
    try {
      await executeJob(executeMessage({ repoPath: "/app" }), [gitRoot], (message) => messages.push(message));
      const complete = messages.find((message) => message.type === "runner:complete");
      const error = messages.find((message) => message.type === "runner:error");
      expect(error).toBeUndefined();
      expect(complete?.type).toBe("runner:complete");
      if (complete?.type === "runner:complete") {
        expect(complete.status).toBe("succeeded");
        expect(complete.output).toContain(`cwd:${gitRoot}`);
        expect(complete.worktreePath).toBe(gitRoot);
        expect(complete.output).not.toContain("ENOENT");
      }
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it("runs without a cwd when job.repoPath is missing and no attached repo exists", async () => {
    const previousPath = process.env.PATH ?? "";
    const bin = await installFakeClaude();
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    const messages: RunnerClientMessage[] = [];
    try {
      await executeJob(executeMessage({ repoPath: "/app" }), [], (message) => messages.push(message));
      const complete = messages.find((message) => message.type === "runner:complete");
      const error = messages.find((message) => message.type === "runner:error");
      expect(error).toBeUndefined();
      expect(complete?.type).toBe("runner:complete");
      if (complete?.type === "runner:complete") {
        expect(complete.status).toBe("succeeded");
        expect(complete.worktreePath).toBeNull();
        expect(complete.output).toContain(`cwd:${process.cwd()}`);
        expect(complete.output).not.toContain("ENOENT");
      }
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it("reads a worktree diff from attachedRepos when job.repoPath does not exist", async () => {
    const gitRoot = await initRepo();
    await writeFile(path.join(gitRoot, "README.md"), "hello\nchanged\n");
    const messages: RunnerClientMessage[] = [];
    const job: DiffJobMessage = {
      type: "runner:diff",
      requestId: "dif_test",
      cardId: "card_test",
      repoPath: "/app",
      branchName: "viocode/card-card_test",
      worktreePath: gitRoot,
    };
    await executeDiff(job, [gitRoot], (message) => messages.push(message));
    const result = messages.find((message) => message.type === "runner:diff-result");
    expect(result?.type).toBe("runner:diff-result");
    if (result?.type === "runner:diff-result") {
      expect(result.ok).toBe(true);
      expect(result.worktreePath).toBe(gitRoot);
      expect(result.changedFiles).toContain("README.md");
      expect(result.unifiedDiff).toContain("changed");
    }
    expect(existsSync("/app")).toBe(false);
  });
});
