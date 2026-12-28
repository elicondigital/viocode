import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { GitProviderId } from "@viocode/core";

const exec = promisify(execFile);

export function stripRemoteCredentials(remote: string): string {
  try {
    const url = new URL(remote);
    url.username = "";
    url.password = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return remote;
  }
}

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

export function gitAuthArgs(provider: GitProviderId, token: string, username?: string | null): string[] {
  if (provider === "bitbucket-cloud" && username) {
    const basic = Buffer.from(`${username}:${token}`).toString("base64");
    return ["-c", `http.extraHeader=AUTHORIZATION: basic ${basic}`];
  }
  return ["-c", `http.extraHeader=AUTHORIZATION: bearer ${token}`];
}

export async function resolvePushRemote(repoRoot: string, fallback: string | null): Promise<string> {
  if (fallback) return stripRemoteCredentials(fallback);
  try {
    const { stdout } = await exec("git", ["remote", "get-url", "origin"], { cwd: repoRoot });
    return stripRemoteCredentials(stdout.trim());
  } catch {
    throw new Error("No git remote is configured for this project.");
  }
}

export async function pushBranch(options: {
  worktreePath: string;
  remoteUrl: string;
  branchName: string;
  provider: GitProviderId;
  token: string;
  username?: string | null;
}): Promise<void> {
  const remote = stripRemoteCredentials(options.remoteUrl);
  const args = [
    ...gitAuthArgs(options.provider, options.token, options.username),
    "push",
    remote,
    `HEAD:refs/heads/${options.branchName}`,
  ];
  try {
    await exec("git", args, {
      cwd: options.worktreePath,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "git push failed";
    throw new Error(redactSecrets(message, options.token));
  }
}

export function redactSecrets(text: string, token: string): string {
  if (!token) return text;
  return text.split(token).join("***");
}
