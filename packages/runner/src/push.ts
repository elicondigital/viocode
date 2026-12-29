import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import {
  classifyPushError,
  fingerprintDiff,
  httpsRemoteUrl,
  isCardBranch,
  isProtectedBranch,
  isSafeGitRemote,
  prepareGitPushEnv,
  redactSecretValues,
  sameGitRepository,
  sanitizeServerEnv,
  secretValuesFromEnv,
  stripRemoteCredentials,
  tokensFromEnv,
  type RunnerClientMessage,
  type RunnerServerMessage,
} from "@viocode/core";
import { inspectPath } from "./allowlist.js";
import type { RunnerRuntime } from "./runtime.js";
import { isGitRepo, resolveWorktreePath, unifiedDiff } from "./worktree.js";

const exec = promisify(execFile);

type PushJob = Extract<RunnerServerMessage, { type: "runner:push" }>;

export async function executePush(
  job: PushJob,
  runtime: RunnerRuntime,
  send: (message: RunnerClientMessage) => void,
): Promise<void> {
  const secrets = secretValuesFromEnv(sanitizeServerEnv(job.env));
  try {
    const result = await pushApprovedBranch(job, runtime);
    send({
      type: "runner:push-result",
      requestId: job.requestId,
      ok: true,
      branchName: result.branchName,
      headSha: result.headSha,
      committed: result.committed,
      usedExistingCredentials: result.usedExistingCredentials,
      remoteUrl: result.remoteUrl,
      defaultBaseBranch: result.defaultBaseBranch,
    });
  } catch (error) {
    const raw = error instanceof Error ? error.message : "Could not push the card branch.";
    const coded = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : null;
    const classified = coded
      ? { code: coded, message: redactSecretValues(raw, secrets) }
      : classifyPushError(redactSecretValues(raw, secrets));
    send({
      type: "runner:push-result",
      requestId: job.requestId,
      ok: false,
      code: classified.code,
      message: classified.message,
    });
  }
}

async function pushApprovedBranch(
  job: PushJob,
  runtime: RunnerRuntime,
): Promise<{
  branchName: string;
  headSha: string;
  committed: boolean;
  usedExistingCredentials: boolean;
  remoteUrl: string;
  defaultBaseBranch: string;
}> {
  if (runtime.permissionMax === "read") {
    const error = new Error("This runner is set to the read permission level, so it will not push.") as Error & { code: string };
    error.code = "permission_denied";
    throw error;
  }
  if (!isCardBranch(job.branchName, job.cardId)) {
    throw new Error("The runner only pushes the card's own branch.");
  }
  const repoPath = requireAllowedRepo(job.repoPath, runtime);
  if (!(await isGitRepo(repoPath))) {
    throw new Error(`Card work needs a git repository. ${repoPath} is not a git checkout.`);
  }
  const worktreePath = resolveWorktreePath(repoPath, job.worktreePath, job.cardId);
  if (!existsSync(worktreePath)) {
    throw new Error("The card worktree does not exist on this runner.");
  }
  if (!inspectPath(worktreePath, runtime.allowedFolders, [runtime.scratchRoot]).allowed) {
    throw new Error("The card worktree is outside the folders this runner is allowed to use.");
  }
  const currentBranch = (await git(["rev-parse", "--abbrev-ref", "HEAD"], worktreePath)).trim();
  if (currentBranch !== job.branchName) {
    throw new Error(`The worktree is on ${currentBranch}, not the card branch ${job.branchName}.`);
  }
  const defaultBaseBranch = (await detectDefaultBaseBranch(repoPath)) || job.defaultBaseBranch || "main";
  if (isProtectedBranch(job.branchName, defaultBaseBranch)) {
    throw new Error("The runner will not push the default or base branch.");
  }
  if (job.diffFingerprint) {
    const current = fingerprintDiff((await unifiedDiff(worktreePath)).unified);
    if (current !== job.diffFingerprint) {
      throw new Error("The worktree changed since this review. Review the new diff and approve again.");
    }
  }

  const origin = await readOrigin(worktreePath);
  if (job.remoteUrl?.trim()) {
    if (!isSafeGitRemote(job.remoteUrl)) {
      throw new Error("The runner refused a remote value that is not a normal git remote.");
    }
    if (!sameGitRepository(job.remoteUrl, origin)) {
      throw new Error("The runner only pushes to the repository this checkout's origin remote points to.");
    }
  }

  const committed = await commitIfNeeded(worktreePath, job.commitMessage);
  const tokenEnv = sanitizeServerEnv(job.env);
  const tokens = tokensFromEnv(tokenEnv);
  const preparedPreview = prepareGitPushEnv({
    toolsRoot: runtime.dataDir,
    remoteUrl: origin,
    tokens,
    username: tokenEnv.BITBUCKET_USERNAME ?? null,
    bitbucketServerBaseUrl: tokenEnv.BITBUCKET_SERVER_BASE_URL ?? null,
  });
  const pushUrl = preparedPreview.token ? httpsRemoteUrl(origin) : origin;
  const prepared = prepareGitPushEnv({
    toolsRoot: runtime.dataDir,
    remoteUrl: pushUrl,
    tokens,
    username: tokenEnv.BITBUCKET_USERNAME ?? null,
    bitbucketServerBaseUrl: tokenEnv.BITBUCKET_SERVER_BASE_URL ?? null,
  });
  try {
    await exec("git", ["push", pushUrl, `HEAD:refs/heads/${job.branchName}`], {
      cwd: worktreePath,
      env: prepared.env,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "git push failed";
    throw new Error(redactSecretValues(message, prepared.secrets));
  }
  const headSha = (await git(["rev-parse", "HEAD"], worktreePath)).trim();
  return {
    branchName: job.branchName,
    headSha,
    committed,
    usedExistingCredentials: !prepared.token,
    remoteUrl: origin,
    defaultBaseBranch,
  };
}

function requireAllowedRepo(repoPath: string, runtime: RunnerRuntime): string {
  const requested = repoPath.trim();
  if (!requested) throw new Error("This card needs a folder on your computer. Set your project folder in Settings.");
  const inspection = inspectPath(requested, runtime.allowedFolders, [runtime.scratchRoot]);
  if (!inspection.allowed || !inspection.resolvedPath) {
    throw new Error(inspection.message ?? `The runner cannot use ${requested}.`);
  }
  return inspection.resolvedPath;
}

async function readOrigin(worktreePath: string): Promise<string> {
  const origin = stripRemoteCredentials((await git(["remote", "get-url", "origin"], worktreePath)).trim());
  if (!origin || !isSafeGitRemote(origin)) {
    throw new Error("No git remote is configured for this project.");
  }
  return origin;
}

export async function detectDefaultBaseBranch(repoPath: string): Promise<string | null> {
  try {
    const symbolic = (await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], repoPath)).trim();
    if (symbolic.startsWith("origin/")) return symbolic.slice("origin/".length);
  } catch {
    /* fall through */
  }
  try {
    const head = (await git(["rev-parse", "--abbrev-ref", "HEAD"], repoPath)).trim();
    if (head && head !== "HEAD" && !head.startsWith("viocode/card-")) return head;
  } catch {
    /* fall through */
  }
  return null;
}

async function commitIfNeeded(worktreePath: string, title: string): Promise<boolean> {
  const status = await git(["status", "--porcelain"], worktreePath);
  if (!status.trim()) return false;
  await git(["add", "-A"], worktreePath);
  const identity = await gitIdentity(worktreePath);
  await git(
    ["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`, "commit", "-m", title || "Viocode card update"],
    worktreePath,
  );
  return true;
}

async function gitIdentity(cwd: string): Promise<{ name: string; email: string }> {
  const name = (await gitAllowFail(["config", "--get", "user.name"], cwd)).trim();
  const email = (await gitAllowFail(["config", "--get", "user.email"], cwd)).trim();
  return { name: name || "Viocode", email: email || "viocode@local" };
}

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, maxBuffer: 8_000_000 });
  return stdout;
}

async function gitAllowFail(args: string[], cwd: string): Promise<string> {
  try {
    return await git(args, cwd);
  } catch {
    return "";
  }
}
