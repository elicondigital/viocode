import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { RunnerClientMessage, RunnerServerMessage } from "@viocode/core";
import { executeDiff, executeJob } from "../src/execute.js";
import { createRunnerRuntime } from "../src/runtime.js";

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
if (process.argv.includes("--help")) {
  process.stdout.write("--permission-mode --permission-prompts --allowedTools --disallowedTools --settings\\n");
  process.exit(0);
}
process.stdout.write("cwd:" + process.cwd() + "\\n");
process.stdout.write("args:" + process.argv.slice(2).join(" ") + "\\n");
process.stdout.write("path0:" + (process.env.PATH || "").split(":")[0] + "\\n");
process.stdout.write("node_options:" + (process.env.NODE_OPTIONS || "") + "\\n");
if (process.env.GITHUB_TOKEN) process.stdout.write("token:" + process.env.GITHUB_TOKEN + "\\n");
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

async function runtimeFor(allowed: string[]) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "viocode-runner-data-"));
  tempDirs.push(dataDir);
  return createRunnerRuntime({ allowedFolders: allowed, dataDir });
}

describe("runner execute path safety", () => {
  it("fails instead of falling back when job.repoPath does not exist", async () => {
    const previousPath = process.env.PATH ?? "";
    const bin = await installFakeClaude();
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    const gitRoot = await initRepo();
    const messages: RunnerClientMessage[] = [];
    try {
      await executeJob(executeMessage({ repoPath: "/app" }), await runtimeFor([gitRoot]), (message) => messages.push(message));
      const complete = messages.find((message) => message.type === "runner:complete");
      const error = messages.find((message) => message.type === "runner:error");
      expect(complete).toBeUndefined();
      expect(error?.type).toBe("runner:error");
      if (error?.type === "runner:error") {
        expect(error.message).toMatch(/does not exist|cannot use|outside/i);
      }
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it("uses a runner scratch directory when no folder is configured", async () => {
    const previousPath = process.env.PATH ?? "";
    const bin = await installFakeClaude();
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    const messages: RunnerClientMessage[] = [];
    const runtime = await runtimeFor([]);
    try {
      await executeJob(executeMessage({ repoPath: null, cardId: null }), runtime, (message) => messages.push(message));
      const complete = messages.find((message) => message.type === "runner:complete");
      const error = messages.find((message) => message.type === "runner:error");
      expect(error).toBeUndefined();
      expect(complete?.type).toBe("runner:complete");
      if (complete?.type === "runner:complete") {
        expect(complete.status).toBe("succeeded");
        expect(complete.worktreePath).toContain(path.join(runtime.dataDir, "scratch"));
        expect(complete.output).toContain(`cwd:${complete.worktreePath}`);
        expect(complete.output).not.toContain(`cwd:${process.cwd()}`);
        expect(complete.output).toContain("--permission-mode");
        expect(complete.output).toContain("dontAsk");
        expect(complete.output).not.toContain("--bare");
      }
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it("fails card work when no folder is configured", async () => {
    const messages: RunnerClientMessage[] = [];
    await executeJob(executeMessage({ repoPath: null, cardId: "crd_1", branchName: "viocode/card-crd_1" }), await runtimeFor([]), (message) =>
      messages.push(message),
    );
    const error = messages.find((message) => message.type === "runner:error");
    expect(error?.type).toBe("runner:error");
    if (error?.type === "runner:error") {
      expect(error.message).toMatch(/folder on your computer/i);
    }
  });

  it("refuses a folder outside the allowlist even if it exists", async () => {
    const allowed = await initRepo();
    const outside = await initRepo();
    const messages: RunnerClientMessage[] = [];
    await executeJob(executeMessage({ repoPath: outside }), await runtimeFor([allowed]), (message) => messages.push(message));
    const error = messages.find((message) => message.type === "runner:error");
    expect(error?.type).toBe("runner:error");
    if (error?.type === "runner:error") {
      expect(error.message).toMatch(/outside the directories/i);
    }
  });

  it("resolves symlinks before checking the allowlist", async () => {
    const allowed = await mkdtemp(path.join(tmpdir(), "viocode-allow-"));
    tempDirs.push(allowed);
    const outside = await initRepo();
    const link = path.join(allowed, "escape");
    await symlink(outside, link);
    const messages: RunnerClientMessage[] = [];
    await executeJob(executeMessage({ repoPath: link }), await runtimeFor([allowed]), (message) => messages.push(message));
    const error = messages.find((message) => message.type === "runner:error");
    expect(error?.type).toBe("runner:error");
    if (error?.type === "runner:error") {
      expect(error.message).toMatch(/outside the directories/i);
    }
  });

  it("reads a worktree diff only from the requested allowed repo", async () => {
    const gitRoot = await initRepo();
    await writeFile(path.join(gitRoot, "README.md"), "hello\nchanged\n");
    const messages: RunnerClientMessage[] = [];
    const job: DiffJobMessage = {
      type: "runner:diff",
      requestId: "dif_test",
      cardId: "card_test",
      repoPath: gitRoot,
      branchName: "viocode/card-card_test",
      worktreePath: gitRoot,
    };
    await executeDiff(job, await runtimeFor([gitRoot]), (message) => messages.push(message));
    const result = messages.find((message) => message.type === "runner:diff-result");
    expect(result?.type).toBe("runner:diff-result");
    if (result?.type === "runner:diff-result") {
      expect(result.ok).toBe(true);
      expect(result.changedFiles).toContain("README.md");
      expect(result.unifiedDiff).toContain("changed");
    }
    expect(existsSync("/app")).toBe(false);
  });

  it("applies chat permission flags, keeps helper tools on PATH, and redacts tokens", async () => {
    const previousPath = process.env.PATH ?? "";
    const bin = await installFakeClaude();
    process.env.PATH = `${bin}${path.delimiter}${previousPath}`;
    const messages: RunnerClientMessage[] = [];
    const runtime = await runtimeFor([]);
    try {
      await executeJob(
        executeMessage({
          repoPath: null,
          cardId: null,
          roomKind: "dm",
          env: {
            GITHUB_TOKEN: "ghp_execute_secret_value",
            PATH: "/tmp/evil",
            NODE_OPTIONS: "--require ./evil.js",
          },
        }),
        runtime,
        (message) => messages.push(message),
      );
      const complete = messages.find((message) => message.type === "runner:complete");
      expect(complete?.type).toBe("runner:complete");
      if (complete?.type === "runner:complete") {
        expect(complete.output).toContain("dontAsk");
        expect(complete.output).toContain("viocode-github");
        expect(complete.output).toContain("Bash(hc *)");
        expect(complete.output).toContain(`path0:${path.join(runtime.dataDir, "cli-shims")}`);
        expect(complete.output).toContain("node_options:");
        expect(complete.output).not.toContain("--require ./evil.js");
        expect(complete.output).toContain("token:***");
        expect(complete.output).not.toContain("ghp_execute_secret_value");
      }
    } finally {
      process.env.PATH = previousPath;
    }
  });

  it("does not read a diff from a fallback repo", async () => {
    const gitRoot = await initRepo();
    const messages: RunnerClientMessage[] = [];
    const job: DiffJobMessage = {
      type: "runner:diff",
      requestId: "dif_test",
      cardId: "card_test",
      repoPath: "/app",
      branchName: "viocode/card-card_test",
      worktreePath: gitRoot,
    };
    await executeDiff(job, await runtimeFor([gitRoot]), (message) => messages.push(message));
    const result = messages.find((message) => message.type === "runner:diff-result");
    expect(result?.type).toBe("runner:diff-result");
    if (result?.type === "runner:diff-result") {
      expect(result.ok).toBe(false);
    }
  });
});
