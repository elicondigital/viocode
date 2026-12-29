import { createHash } from "node:crypto";
import path from "node:path";
import type { GitProviderId } from "./models.js";
import { defaultCliToolsDir, installCliTools } from "./cli-tools.js";

export interface ParsedGitRemote {
  provider: GitProviderId | null;
  host: string;
  owner: string;
  repo: string;
}

export function fingerprintDiff(unified: string): string {
  return createHash("sha256").update(unified).digest("hex");
}

export function stripRemoteCredentials(remote: string): string {
  try {
    const url = new URL(remote);
    url.username = "";
    url.password = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return remote.replace(/\/\/[^/@]+@/, "//");
  }
}

export function parseGitRemote(remote: string): ParsedGitRemote | null {
  const cleaned = stripRemoteCredentials(remote.trim());
  if (!cleaned) return null;
  const ssh = /^(?:ssh:\/\/)?(?:git@)?([^/:]+)[:/](.+)$/.exec(cleaned);
  let host = "";
  let repoPath = "";
  try {
    const url = new URL(cleaned);
    host = url.hostname.toLowerCase();
    repoPath = url.pathname.replace(/^\/+/, "");
  } catch {
    if (!ssh) return null;
    host = (ssh[1] ?? "").toLowerCase();
    repoPath = ssh[2] ?? "";
  }
  repoPath = repoPath.replace(/\.git$/i, "").replace(/\/+$/, "");
  const parts = repoPath.split("/").filter(Boolean);
  if (!host || parts.length < 2) return null;
  if (host === "github.com" || host.endsWith(".github.com")) {
    return { provider: "github", host, owner: parts[0]!, repo: parts[1]! };
  }
  if (host === "bitbucket.org") {
    return { provider: "bitbucket-cloud", host, owner: parts[0]!, repo: parts[1]! };
  }
  if (parts[0] === "scm" && parts.length >= 3) {
    return { provider: "bitbucket-server", host, owner: parts[1]!, repo: parts[2]! };
  }
  return { provider: null, host, owner: parts[parts.length - 2]!, repo: parts[parts.length - 1]! };
}

export function isProtectedBranch(branchName: string, defaultBaseBranch: string): boolean {
  const branch = branchName.trim();
  const base = defaultBaseBranch.trim() || "main";
  if (!branch) return true;
  if (branch === base) return true;
  if (branch === "main" || branch === "master") return true;
  if (branch === `refs/heads/${base}` || branch === "refs/heads/main" || branch === "refs/heads/master") return true;
  return false;
}

export function isCardBranch(branchName: string, cardId: string): boolean {
  return branchName === `viocode/card-${cardId}`;
}

export function remoteHost(remoteUrl: string): string | null {
  const parsed = parseGitRemote(remoteUrl);
  if (parsed?.host) return parsed.host;
  try {
    return new URL(remoteUrl).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

export function prepareGitPushEnv(options: {
  toolsRoot: string;
  remoteUrl: string;
  token?: string | null;
  username?: string | null;
  provider?: GitProviderId | null;
  bitbucketServerBaseUrl?: string | null;
  baseEnv?: NodeJS.ProcessEnv;
}): { env: NodeJS.ProcessEnv; secrets: string[]; toolsDir: string | null } {
  const env: NodeJS.ProcessEnv = { ...(options.baseEnv ?? process.env) };
  env.GIT_TERMINAL_PROMPT = "0";
  env.GCM_INTERACTIVE = "never";
  delete env.GIT_ASKPASS;
  const token = options.token?.trim() ?? "";
  if (!token) {
    return { env, secrets: [], toolsDir: null };
  }
  const toolsDir = installCliTools(defaultCliToolsDir(options.toolsRoot));
  const host = remoteHost(options.remoteUrl);
  const provider = options.provider ?? parseGitRemote(options.remoteUrl)?.provider ?? null;
  if (provider === "github" || host === "github.com") {
    env.GITHUB_TOKEN = token;
    env.GH_TOKEN = token;
  } else if (provider === "bitbucket-cloud" || host === "bitbucket.org") {
    env.BITBUCKET_TOKEN = token;
    if (options.username) env.BITBUCKET_USERNAME = options.username;
  } else if (provider === "bitbucket-server") {
    env.BITBUCKET_SERVER_TOKEN = token;
    if (options.bitbucketServerBaseUrl) env.BITBUCKET_SERVER_BASE_URL = options.bitbucketServerBaseUrl;
    if (options.username) env.BITBUCKET_USERNAME = options.username;
  } else {
    env.GITHUB_TOKEN = token;
  }
  if (host) env.VIOCODE_GIT_HOST = host;
  applyHostScopedGitCredentials(env, toolsDir);
  return { env, secrets: [token], toolsDir };
}

export function applyHostScopedGitCredentials(env: NodeJS.ProcessEnv, toolsDir: string): void {
  const helper = `!${path.join(toolsDir, "viocode-git-credential")}`;
  const entries: Array<[string, string]> = [];
  const seen = new Set<string>();
  const add = (host: string) => {
    const key = `credential.https://${host}.helper`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push([key, helper]);
  };
  if (env.GITHUB_TOKEN || env.GH_TOKEN) add("github.com");
  if (env.BITBUCKET_TOKEN) add("bitbucket.org");
  const serverHost = bitbucketServerHost(env.BITBUCKET_SERVER_BASE_URL);
  if (env.BITBUCKET_SERVER_TOKEN && serverHost) add(serverHost);
  const extraHost = env.VIOCODE_GIT_HOST?.trim().toLowerCase();
  if (extraHost && extraHost !== "github.com" && extraHost !== "bitbucket.org") add(extraHost);
  if (entries.length === 0) {
    delete env.GIT_CONFIG_COUNT;
    return;
  }
  env.GIT_CONFIG_COUNT = String(entries.length);
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
}

function bitbucketServerHost(baseUrl: string | undefined): string | null {
  if (!baseUrl) return null;
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.hostname || null;
  } catch {
    return null;
  }
}

export function classifyPushError(message: string): { code: string; message: string } {
  const text = message.toLowerCase();
  if (text.includes("authentication failed") || text.includes("invalid username or password") || text.includes("403") || text.includes("401") || text.includes("permission") || text.includes("access denied") || text.includes("could not read username")) {
    return {
      code: "missing_permissions",
      message: "The git remote rejected the credentials. Check that the token can push this repository, or that this machine already has git credentials for the remote.",
    };
  }
  if (text.includes("rejected") || text.includes("non-fast-forward") || text.includes("fetch first") || text.includes("failed to push")) {
    return {
      code: "push_rejected",
      message: "The remote rejected the push. Fetch the card branch, resolve the conflict, and approve again. Viocode does not force push.",
    };
  }
  return { code: "push_failed", message };
}
