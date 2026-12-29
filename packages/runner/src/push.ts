import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import {
  classifyPushError,
  fingerprintDiff,
  isCardBranch,
  isProtectedBranch,
  prepareGitPushEnv,
  redactSecretValues,
  sanitizeServerEnv,
  secretValuesFromEnv,
  stripRemoteCredentials,
  type GitProviderId,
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
): Promise<{ branchName: string; headSha: string; committed: boolean; usedExistingCredentials: boolean; remoteUrl: string }> {
  if (runtime.permissionMax === "read") {
    const error = new Error("This runner is set to the read permission level, so it will not push.") as Error & { code: string };
    error.code = "permission_denied";
    throw error;
  }
  if (!isCardBranch(job.branchName, job.cardId)) {
    throw new Error("The runner only pushes the card's own branch.");
  }
  if (isProtectedBranch(job.branchName, job.defaultBaseBranch)) {
    throw new Error("The runner will not push the default or base branch.");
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
  if (job.diffFingerprint) {
    const current = fingerprintDiff((await unifiedDiff(worktreePath)).unified);
    if (current !== job.diffFingerprint) {
      throw new Error("The worktree changed since this review. Review the new diff and approve again.");
    }
  }

  const committed = await commitIfNeeded(worktreePath, job.commitMessage);
  let remote = stripRemoteCredentials(job.remoteUrl);
  if (!remote) {
    remote = stripRemoteCredentials((await git(["remote", "get-url", "origin"], worktreePath)).trim());
  }
  if (!remote) throw new Error("No git remote is configured for this project.");
  const tokenEnv = sanitizeServerEnv(job.env);
  const token =
    tokenEnv.GITHUB_TOKEN || tokenEnv.GH_TOKEN || tokenEnv.BITBUCKET_TOKEN || tokenEnv.BITBUCKET_SERVER_TOKEN || "";
  const provider = providerFromEnv(tokenEnv, remote);
  const prepared = prepareGitPushEnv({
    toolsRoot: runtime.dataDir,
    remoteUrl: remote,
    token: token || null,
    username: tokenEnv.BITBUCKET_USERNAME ?? null,
    provider,
    bitbucketServerBaseUrl: tokenEnv.BITBUCKET_SERVER_BASE_URL ?? null,
  });
  try {
    await exec("git", ["push", remote, `HEAD:refs/heads/${job.branchName}`], {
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
    usedExistingCredentials: !token,
    remoteUrl: remote,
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

async function commitIfNeeded(worktreePath: string, title: string): Promise<boolean> {
  const status = await git(["status", "--porcelain"], worktreePath);
  if (!status.trim()) return false;
  await git(["add", "-A"], worktreePath);
  await git(["-c", "user.name=Viocode", "-c", "user.email=viocode@local", "commit", "-m", title || "Viocode card update"], worktreePath);
  return true;
}

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, maxBuffer: 8_000_000 });
  return stdout;
}

function providerFromEnv(env: Record<string, string>, remote: string): GitProviderId | null {
  if (env.GITHUB_TOKEN || env.GH_TOKEN) return "github";
  if (env.BITBUCKET_SERVER_TOKEN) return "bitbucket-server";
  if (env.BITBUCKET_TOKEN) return "bitbucket-cloud";
  if (remote.includes("github.com")) return "github";
  if (remote.includes("bitbucket.org")) return "bitbucket-cloud";
  return null;
}
