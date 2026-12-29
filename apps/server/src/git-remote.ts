import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import {
  classifyPushError,
  parseGitRemote,
  prepareGitPushEnv,
  stripRemoteCredentials,
  type GitProviderId,
} from "@viocode/core";

const exec = promisify(execFile);

export { stripRemoteCredentials };

export function defaultRemoteUrl(provider: GitProviderId, owner: string, repo: string, baseUrl?: string | null): string {
  if (provider === "github") {
    if (baseUrl && !baseUrl.includes("api.github.com")) {
      const origin = baseUrl.replace(/\/api\/v3\/?$/, "").replace(/\/$/, "");
      return `${origin}/${owner}/${repo}.git`;
    }
    return `https://github.com/${owner}/${repo}.git`;
  }
  if (provider === "bitbucket-cloud") {
    return `https://bitbucket.org/${owner}/${repo}.git`;
  }
  const root = (baseUrl ?? "").replace(/\/$/, "");
  return `${root}/scm/${owner.toLowerCase()}/${repo}.git`;
}

export async function resolvePushRemote(repoRoot: string | null, fallback: string | null): Promise<string> {
  if (fallback) return stripRemoteCredentials(fallback);
  if (!repoRoot) throw new Error("No git remote is configured for this project.");
  try {
    const { stdout } = await exec("git", ["remote", "get-url", "origin"], { cwd: repoRoot });
    return stripRemoteCredentials(stdout.trim());
  } catch {
    throw new Error("No git remote is configured for this project.");
  }
}

export async function readCheckoutRemote(repoRoot: string): Promise<string | null> {
  try {
    const { stdout } = await exec("git", ["remote", "get-url", "origin"], { cwd: repoRoot });
    return stripRemoteCredentials(stdout.trim()) || null;
  } catch {
    return null;
  }
}

export async function pushBranch(options: {
  worktreePath: string;
  remoteUrl: string;
  branchName: string;
  provider?: GitProviderId | null;
  token?: string | null;
  username?: string | null;
  bitbucketServerBaseUrl?: string | null;
}): Promise<void> {
  const remote = stripRemoteCredentials(options.remoteUrl);
  const prepared = prepareGitPushEnv({
    toolsRoot: tmpdir(),
    remoteUrl: remote,
    token: options.token,
    username: options.username,
    provider: options.provider ?? parseGitRemote(remote)?.provider ?? null,
    bitbucketServerBaseUrl: options.bitbucketServerBaseUrl,
  });
  try {
    await exec("git", ["push", remote, `HEAD:refs/heads/${options.branchName}`], {
      cwd: options.worktreePath,
      env: prepared.env,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "git push failed";
    const redacted = redactSecrets(message, options.token ?? "");
    throw new Error(classifyPushError(redacted).message);
  }
}

export function redactSecrets(text: string, token: string): string {
  if (!token) return text;
  return text.split(token).join("***");
}
