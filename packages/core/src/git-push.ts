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

export interface GitPushTokens {
  githubToken?: string | null;
  bitbucketToken?: string | null;
  bitbucketServerToken?: string | null;
  bitbucketUsername?: string | null;
  bitbucketServerBaseUrl?: string | null;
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

export function isSafeGitRemote(remote: string): boolean {
  const value = remote.trim();
  if (!value) return false;
  if (value.startsWith("-") || value.includes("\0") || value.includes("\n") || value.includes("\r")) return false;
  if (/[\s]/.test(value) && !value.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(value)) return false;
  if (/^(ext|fd|hg)::/i.test(value)) return false;
  return true;
}

export function parseGitRemote(remote: string): ParsedGitRemote | null {
  const cleaned = stripRemoteCredentials(remote.trim());
  if (!cleaned || !isSafeGitRemote(cleaned)) return null;
  const ssh = /^(?:ssh:\/\/)?(?:git@)?([^/:]+)[:/](.+)$/.exec(cleaned);
  let host = "";
  let repoPath = "";
  try {
    const url = new URL(cleaned);
    if (url.protocol === "file:") return null;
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

export function sameGitRepository(left: string, right: string): boolean {
  const a = stripRemoteCredentials(left.trim());
  const b = stripRemoteCredentials(right.trim());
  if (!a || !b) return false;
  const parsedA = parseGitRemote(a);
  const parsedB = parseGitRemote(b);
  if (parsedA && parsedB) {
    return parsedA.host === parsedB.host && parsedA.owner === parsedB.owner && parsedA.repo === parsedB.repo;
  }
  return normalizeLocalRemote(a) === normalizeLocalRemote(b);
}

export function httpsRemoteUrl(remote: string): string {
  const cleaned = stripRemoteCredentials(remote.trim());
  const parsed = parseGitRemote(cleaned);
  if (!parsed) return cleaned;
  if (cleaned.startsWith("https://") || cleaned.startsWith("http://")) return cleaned;
  if (parsed.provider === "bitbucket-server") {
    return `https://${parsed.host}/scm/${parsed.owner.toLowerCase()}/${parsed.repo}.git`;
  }
  return `https://${parsed.host}/${parsed.owner}/${parsed.repo}.git`;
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

export function tokenForRemote(remoteUrl: string, tokens: GitPushTokens): {
  token: string;
  provider: GitProviderId | null;
  username: string | null;
} {
  const parsed = parseGitRemote(remoteUrl);
  if (!parsed) return { token: "", provider: null, username: null };
  if (parsed.host === "github.com" && tokens.githubToken?.trim()) {
    return { token: tokens.githubToken.trim(), provider: "github", username: null };
  }
  if (parsed.host === "bitbucket.org" && tokens.bitbucketToken?.trim()) {
    return {
      token: tokens.bitbucketToken.trim(),
      provider: "bitbucket-cloud",
      username: tokens.bitbucketUsername?.trim() || null,
    };
  }
  const serverHost = bitbucketServerHost(tokens.bitbucketServerBaseUrl ?? undefined);
  if (serverHost && parsed.host === serverHost && tokens.bitbucketServerToken?.trim()) {
    return {
      token: tokens.bitbucketServerToken.trim(),
      provider: "bitbucket-server",
      username: tokens.bitbucketUsername?.trim() || null,
    };
  }
  return { token: "", provider: parsed.provider, username: tokens.bitbucketUsername?.trim() || null };
}

export function tokensFromEnv(env: Record<string, string | undefined>): GitPushTokens {
  return {
    githubToken: env.GITHUB_TOKEN || env.GH_TOKEN || null,
    bitbucketToken: env.BITBUCKET_TOKEN || null,
    bitbucketServerToken: env.BITBUCKET_SERVER_TOKEN || null,
    bitbucketUsername: env.BITBUCKET_USERNAME || null,
    bitbucketServerBaseUrl: env.BITBUCKET_SERVER_BASE_URL || null,
  };
}

export function prepareGitPushEnv(options: {
  toolsRoot: string;
  remoteUrl: string;
  token?: string | null;
  username?: string | null;
  provider?: GitProviderId | null;
  bitbucketServerBaseUrl?: string | null;
  tokens?: GitPushTokens;
  baseEnv?: NodeJS.ProcessEnv;
}): { env: NodeJS.ProcessEnv; secrets: string[]; toolsDir: string | null; token: string; provider: GitProviderId | null } {
  const env: NodeJS.ProcessEnv = { ...(options.baseEnv ?? process.env) };
  env.GIT_TERMINAL_PROMPT = "0";
  env.GCM_INTERACTIVE = "never";
  delete env.GIT_ASKPASS;
  delete env.VIOCODE_GIT_HOST;
  const tokens = options.tokens ?? {
    githubToken: !options.provider || options.provider === "github" ? options.token : null,
    bitbucketToken: options.provider === "bitbucket-cloud" ? options.token : null,
    bitbucketServerToken: options.provider === "bitbucket-server" ? options.token : null,
    bitbucketUsername: options.username,
    bitbucketServerBaseUrl: options.bitbucketServerBaseUrl,
  };
  const picked = tokenForRemote(options.remoteUrl, tokens);
  if (!picked.token) {
    return { env, secrets: [], toolsDir: null, token: "", provider: picked.provider };
  }
  const toolsDir = installCliTools(defaultCliToolsDir(options.toolsRoot));
  const parsed = parseGitRemote(options.remoteUrl);
  if (parsed?.host === "github.com") {
    env.GITHUB_TOKEN = picked.token;
    env.GH_TOKEN = picked.token;
  } else if (parsed?.host === "bitbucket.org") {
    env.BITBUCKET_TOKEN = picked.token;
    if (options.username || picked.username) env.BITBUCKET_USERNAME = options.username || picked.username || undefined;
  } else if (picked.provider === "bitbucket-server") {
    env.BITBUCKET_SERVER_TOKEN = picked.token;
    if (options.bitbucketServerBaseUrl || tokens.bitbucketServerBaseUrl) {
      env.BITBUCKET_SERVER_BASE_URL = options.bitbucketServerBaseUrl || tokens.bitbucketServerBaseUrl || undefined;
    }
    if (options.username || picked.username) env.BITBUCKET_USERNAME = options.username || picked.username || undefined;
  }
  applyHostScopedGitCredentials(env, toolsDir, { resetInherited: true });
  return { env, secrets: [picked.token], toolsDir, token: picked.token, provider: picked.provider };
}

export function appendGitConfigEntries(env: NodeJS.ProcessEnv, extra: Array<[string, string]>): void {
  const existing = Number(env.GIT_CONFIG_COUNT ?? 0);
  const start = Number.isFinite(existing) && existing > 0 ? existing : 0;
  extra.forEach(([key, value], offset) => {
    env[`GIT_CONFIG_KEY_${start + offset}`] = key;
    env[`GIT_CONFIG_VALUE_${start + offset}`] = value;
  });
  env.GIT_CONFIG_COUNT = String(start + extra.length);
}

export function applyHostScopedGitCredentials(
  env: NodeJS.ProcessEnv,
  toolsDir: string,
  options: { resetInherited?: boolean; hostsFromSecretsFile?: boolean } = {},
): void {
  const helper = `!${path.join(toolsDir, "viocode-git-credential")}`;
  const entries: Array<[string, string]> = [];
  const seen = new Set<string>();
  const add = (host: string) => {
    const key = `credential.https://${host}.helper`;
    if (seen.has(key)) return;
    seen.add(key);
    if (options.resetInherited) entries.push([key, ""]);
    entries.push([key, helper]);
  };
  const secretsFile = Boolean(options.hostsFromSecretsFile && env.VIOCODE_JOB_SECRETS);
  if (env.GITHUB_TOKEN || env.GH_TOKEN || secretsFile) add("github.com");
  if (env.BITBUCKET_TOKEN || secretsFile) add("bitbucket.org");
  const serverHost = bitbucketServerHost(env.BITBUCKET_SERVER_BASE_URL);
  if ((env.BITBUCKET_SERVER_TOKEN || secretsFile) && serverHost) add(serverHost);
  if (entries.length === 0) {
    if (!env.GIT_CONFIG_COUNT) delete env.GIT_CONFIG_COUNT;
    return;
  }
  env.GIT_CONFIG_COUNT = String(entries.length);
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
}

export const AGENT_PUSH_DISABLED_URL = "disabled://viocode-approval-required";

export function disableAgentGitPush(env: NodeJS.ProcessEnv): void {
  appendGitConfigEntries(env, [
    ["remote.origin.pushurl", AGENT_PUSH_DISABLED_URL],
    ["push.default", "nothing"],
  ]);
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

function normalizeLocalRemote(remote: string): string {
  return remote.replace(/\/+$/, "").replace(/\.git$/i, "");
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
