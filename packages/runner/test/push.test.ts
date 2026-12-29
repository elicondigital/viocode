import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { RunnerClientMessage, RunnerServerMessage } from "@viocode/core";
import { fingerprintDiff } from "@viocode/core";
import { executePush } from "../src/push.js";
import { createRunnerRuntime } from "../src/runtime.js";
import { ensureWorktree, resolveWorktreePath, reviewBase, unifiedDiff } from "../src/worktree.js";

const exec = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

async function initRepo(): Promise<{ checkout: string; remote: string }> {
  const checkout = await mkdtemp(path.join(tmpdir(), "viocode-push-src-"));
  const remote = await mkdtemp(path.join(tmpdir(), "viocode-push-remote-"));
  tempDirs.push(checkout, remote);
  await exec("git", ["init", "--bare"], { cwd: remote });
  await exec("git", ["init", "-b", "main"], { cwd: checkout });
  await exec("git", ["config", "user.email", "test@example.com"], { cwd: checkout });
  await exec("git", ["config", "user.name", "Viocode Test"], { cwd: checkout });
  await writeFile(path.join(checkout, "README.md"), "hello\n");
  await exec("git", ["add", "."], { cwd: checkout });
  await exec("git", ["commit", "-m", "init"], { cwd: checkout });
  await exec("git", ["remote", "add", "origin", remote], { cwd: checkout });
  await exec("git", ["push", "-u", "origin", "HEAD:main"], { cwd: checkout });
  return { checkout, remote };
}

function pushMessage(overrides: Partial<Extract<RunnerServerMessage, { type: "runner:push" }>> = {}): Extract<
  RunnerServerMessage,
  { type: "runner:push" }
> {
  return {
    type: "runner:push",
    requestId: "psh_test",
    cardId: "crd_test",
    repoPath: "/tmp",
    branchName: "viocode/card-crd_test",
    worktreePath: ".viocode/worktrees/crd_test",
    remoteUrl: "",
    defaultBaseBranch: "main",
    commitMessage: "Ship card",
    ...overrides,
  };
}

describe("runner approved push", () => {
  it("commits leftover worktree changes and pushes only the card branch", async () => {
    const { checkout, remote } = await initRepo();
    const dataDir = await mkdtemp(path.join(tmpdir(), "viocode-push-data-"));
    tempDirs.push(dataDir);
    const runtime = createRunnerRuntime({ allowedFolders: [checkout], dataDir });
    const worktreePath = resolveWorktreePath(checkout, ".viocode/worktrees/crd_test", "crd_test");
    await ensureWorktree(checkout, "viocode/card-crd_test", worktreePath);
    await writeFile(path.join(worktreePath, "change.txt"), "from runner\n");
    const fingerprint = fingerprintDiff((await unifiedDiff(worktreePath)).unified);
    const messages: RunnerClientMessage[] = [];
    await executePush(
      pushMessage({ repoPath: checkout, remoteUrl: remote, diffFingerprint: fingerprint }),
      runtime,
      (message) => messages.push(message),
    );
    expect(messages[0]).toMatchObject({ type: "runner:push-result", ok: true, committed: true });
    const pushed = await exec("git", ["rev-parse", "viocode/card-crd_test"], { cwd: remote });
    expect(pushed.stdout.trim()).toHaveLength(40);
    const main = await exec("git", ["rev-parse", "main"], { cwd: remote });
    expect(main.stdout.trim()).not.toBe(pushed.stdout.trim());
  });

  it("refuses read permission, the base branch, a mismatched fingerprint, and folders outside the allowlist", async () => {
    const { checkout, remote } = await initRepo();
    const dataDir = await mkdtemp(path.join(tmpdir(), "viocode-push-deny-"));
    tempDirs.push(dataDir);
    const worktreePath = resolveWorktreePath(checkout, ".viocode/worktrees/crd_test", "crd_test");
    await ensureWorktree(checkout, "viocode/card-crd_test", worktreePath);
    await writeFile(path.join(worktreePath, "change.txt"), "nope\n");

    const readRuntime = createRunnerRuntime({ allowedFolders: [checkout], dataDir, permissionMax: "read" });
    const readMessages: RunnerClientMessage[] = [];
    await executePush(pushMessage({ repoPath: checkout, remoteUrl: remote }), readRuntime, (message) => readMessages.push(message));
    expect(readMessages[0]).toMatchObject({ ok: false, code: "permission_denied" });

    const runtime = createRunnerRuntime({ allowedFolders: [checkout], dataDir });
    const baseMessages: RunnerClientMessage[] = [];
    await executePush(
      pushMessage({ repoPath: checkout, remoteUrl: remote, branchName: "main" }),
      runtime,
      (message) => baseMessages.push(message),
    );
    expect(baseMessages[0]).toMatchObject({ ok: false });
    expect(String((baseMessages[0] as { message?: string }).message)).toMatch(/card's own branch|default or base/i);

    const stale: RunnerClientMessage[] = [];
    await executePush(
      pushMessage({ repoPath: checkout, remoteUrl: remote, diffFingerprint: "deadbeef" }),
      runtime,
      (message) => stale.push(message),
    );
    expect(stale[0]).toMatchObject({ ok: false });
    expect(String((stale[0] as { message?: string }).message)).toMatch(/changed since this review/i);

    const outside: RunnerClientMessage[] = [];
    await executePush(
      pushMessage({ repoPath: "/tmp", remoteUrl: remote }),
      runtime,
      (message) => outside.push(message),
    );
    expect(outside[0]).toMatchObject({ ok: false });
  });

  it("refuses a server remote that does not match origin and ignores option-like remotes", async () => {
    const { checkout, remote } = await initRepo();
    const dataDir = await mkdtemp(path.join(tmpdir(), "viocode-push-remote-"));
    tempDirs.push(dataDir);
    const runtime = createRunnerRuntime({ allowedFolders: [checkout], dataDir });
    const worktreePath = resolveWorktreePath(checkout, ".viocode/worktrees/crd_test", "crd_test");
    await ensureWorktree(checkout, "viocode/card-crd_test", worktreePath);
    await writeFile(path.join(worktreePath, "change.txt"), "safe\n");

    const mismatch: RunnerClientMessage[] = [];
    await executePush(
      pushMessage({ repoPath: checkout, remoteUrl: "https://evil.example/acme/other.git" }),
      runtime,
      (message) => mismatch.push(message),
    );
    expect(mismatch[0]).toMatchObject({ ok: false });
    expect(String((mismatch[0] as { message?: string }).message)).toMatch(/origin remote/i);

    const optionLike: RunnerClientMessage[] = [];
    await executePush(
      pushMessage({ repoPath: checkout, remoteUrl: "--upload-pack=evil" }),
      runtime,
      (message) => optionLike.push(message),
    );
    expect(optionLike[0]).toMatchObject({ ok: false });
    expect(String((optionLike[0] as { message?: string }).message)).toMatch(/not a normal git remote/i);
    expect(String((optionLike[0] as { message?: string }).message)).not.toMatch(/force push/i);
    void remote;
  });

  it("uses the configured git identity and diffs from the worktree branch point", async () => {
    const { checkout } = await initRepo();
    await writeFile(path.join(checkout, "local-only.txt"), "unpushed\n");
    await exec("git", ["add", "."], { cwd: checkout });
    await exec("git", ["commit", "-m", "local only"], { cwd: checkout });
    const worktreePath = resolveWorktreePath(checkout, ".viocode/worktrees/crd_test", "crd_test");
    await ensureWorktree(checkout, "viocode/card-crd_test", worktreePath);
    await writeFile(path.join(worktreePath, "change.txt"), "agent\n");
    const diff = await unifiedDiff(worktreePath);
    expect(diff.files.some((file) => file.path === "change.txt")).toBe(true);
    expect(diff.files.some((file) => file.path === "local-only.txt")).toBe(false);
    expect(await reviewBase(worktreePath)).toBeTruthy();

    const dataDir = await mkdtemp(path.join(tmpdir(), "viocode-push-ident-"));
    tempDirs.push(dataDir);
    const runtime = createRunnerRuntime({ allowedFolders: [checkout], dataDir });
    const messages: RunnerClientMessage[] = [];
    await executePush(pushMessage({ repoPath: checkout }), runtime, (message) => messages.push(message));
    expect(messages[0]).toMatchObject({ ok: true, committed: true });
    const author = await exec("git", ["log", "-1", "--format=%an <%ae>"], { cwd: worktreePath });
    expect(author.stdout.trim()).toBe("Viocode Test <test@example.com>");
  });
});
