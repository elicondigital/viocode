import {
  createGitProvider,
  parseGitRemote,
  tokenForRemote,
  type GitProvider,
  type GitProviderId,
  type GitPushTokens,
  type Project,
} from "@viocode/core";
import { decryptSecret, type SecretBox } from "./crypto.js";
import type { Store } from "./store.js";

export interface ResolvedGit {
  provider: GitProvider;
  providerId: GitProviderId;
  token: string;
  username: string | null;
  owner: string;
  repo: string;
  baseUrl: string | null;
  defaultBaseBranch: string;
}

export interface ShipGitContext {
  providerId: GitProviderId | null;
  token: string;
  username: string | null;
  owner: string | null;
  repo: string | null;
  baseUrl: string | null;
  defaultBaseBranch: string;
  provider: GitProvider | null;
  tokens: GitPushTokens;
}

export async function resolveShipGit(options: {
  store: Store;
  secretBox: SecretBox;
  project: Project;
  agentId?: string | null;
  remoteUrl?: string | null;
  fetchImpl?: typeof fetch;
  allowEnvFallback?: boolean;
  detectedBaseBranch?: string | null;
}): Promise<ShipGitContext> {
  const integration = await options.store.getGitIntegration(options.project.id);
  const allowEnvFallback = options.allowEnvFallback !== false;
  const parsed = options.remoteUrl ? parseGitRemote(options.remoteUrl) : null;
  const tokens = await collectShipTokens({
    store: options.store,
    secretBox: options.secretBox,
    agentId: options.agentId,
    integrationToken: integration?.encryptedToken ? decryptSecret(integration.encryptedToken, options.secretBox.key) : "",
    integrationProvider: integration?.provider ?? options.project.gitProvider ?? null,
    username: integration?.username ?? (allowEnvFallback ? process.env.BITBUCKET_USERNAME ?? null : null),
    baseUrl: integration?.baseUrl ?? null,
    allowEnvFallback,
  });
  const matched = options.remoteUrl ? tokenForRemote(options.remoteUrl, tokens) : { token: "", provider: parsed?.provider ?? null, username: tokens.bitbucketUsername ?? null };
  const providerId =
    integration?.provider ??
    options.project.gitProvider ??
    matched.provider ??
    parsed?.provider ??
    (allowEnvFallback ? envProvider() : null);
  let token = matched.token;
  if (!token && integration?.encryptedToken) {
    token = decryptSecret(integration.encryptedToken, options.secretBox.key);
  }
  if (!token) {
    token = tokens.githubToken || tokens.bitbucketToken || tokens.bitbucketServerToken || "";
  }
  if (!token && allowEnvFallback) {
    token = envToken(providerId) ?? "";
  }
  const owner = integration?.owner ?? parsed?.owner ?? (allowEnvFallback && providerId ? envOwner(providerId) : null);
  const repo = integration?.repo ?? parsed?.repo ?? (allowEnvFallback && providerId ? envRepo(providerId) : null);
  const baseUrl = integration?.baseUrl ?? (allowEnvFallback && providerId ? envBase(providerId) : null);
  const username = integration?.username ?? tokens.bitbucketUsername ?? (allowEnvFallback ? process.env.BITBUCKET_USERNAME ?? null : null);
  const defaultBaseBranch = integration?.defaultBaseBranch || options.detectedBaseBranch || "main";
  const provider =
    providerId && token && owner && repo
      ? createGitProvider(providerConfig(providerId, owner, repo, token, username, baseUrl), options.fetchImpl)
      : null;
  return { providerId, token, username, owner, repo, baseUrl, defaultBaseBranch, provider, tokens };
}

async function collectShipTokens(options: {
  store: Store;
  secretBox: SecretBox;
  agentId?: string | null;
  integrationToken: string;
  integrationProvider: GitProviderId | null;
  username: string | null;
  baseUrl: string | null;
  allowEnvFallback: boolean;
}): Promise<GitPushTokens> {
  const tokens: GitPushTokens = {
    bitbucketUsername: options.username,
    bitbucketServerBaseUrl: options.baseUrl,
  };
  if (options.agentId) {
    const envVars = await options.store.listEnvVars(options.agentId);
    for (const row of envVars) {
      if (!row.encryptedValue) continue;
      const value = decryptSecret(row.encryptedValue, options.secretBox.key);
      if (row.key === "GITHUB_TOKEN" || row.key === "GH_TOKEN") tokens.githubToken = tokens.githubToken || value;
      if (row.key === "BITBUCKET_TOKEN") tokens.bitbucketToken = value;
      if (row.key === "BITBUCKET_SERVER_TOKEN") tokens.bitbucketServerToken = value;
      if (row.key === "BITBUCKET_USERNAME") tokens.bitbucketUsername = value;
      if (row.key === "BITBUCKET_SERVER_BASE_URL") tokens.bitbucketServerBaseUrl = value;
    }
  }
  if (options.integrationToken) {
    if (options.integrationProvider === "bitbucket-cloud") tokens.bitbucketToken ||= options.integrationToken;
    else if (options.integrationProvider === "bitbucket-server") tokens.bitbucketServerToken ||= options.integrationToken;
    else tokens.githubToken ||= options.integrationToken;
  }
  if (options.allowEnvFallback) {
    tokens.githubToken ||= process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
    tokens.bitbucketToken ||= process.env.BITBUCKET_TOKEN || null;
    tokens.bitbucketServerToken ||= process.env.BITBUCKET_SERVER_TOKEN || null;
    tokens.bitbucketServerBaseUrl ||= process.env.BITBUCKET_SERVER_BASE_URL || null;
  }
  return tokens;
}

export async function resolveGitProvider(options: {
  store: Store;
  secretBox: SecretBox;
  project: Project;
  agentId?: string | null;
  fetchImpl?: typeof fetch;
  allowEnvFallback?: boolean;
}): Promise<ResolvedGit | null> {
  const integration = await options.store.getGitIntegration(options.project.id);
  const allowEnvFallback = options.allowEnvFallback !== false;
  const providerId = integration?.provider ?? options.project.gitProvider;
  if (!providerId) return allowEnvFallback ? envFallback(options.project, options.fetchImpl) : null;

  let token = "";
  if (options.agentId) {
    const envVars = await options.store.listEnvVars(options.agentId);
    const wanted = providerId === "github" ? ["GITHUB_TOKEN"] : ["BITBUCKET_TOKEN", "BITBUCKET_SERVER_TOKEN"];
    for (const row of envVars) {
      if (wanted.includes(row.key)) {
        token = decryptSecret(row.encryptedValue, options.secretBox.key);
        break;
      }
    }
  }
  if (!token && integration?.encryptedToken) {
    token = decryptSecret(integration.encryptedToken, options.secretBox.key);
  }
  if (!token) {
    if (!allowEnvFallback) return null;
    const fallback = envFallback(options.project, options.fetchImpl);
    if (fallback) return fallback;
    return null;
  }

  const owner = integration?.owner ?? (allowEnvFallback ? envOwner(providerId) : null);
  const repo = integration?.repo ?? (allowEnvFallback ? envRepo(providerId) : null);
  if (!owner || !repo) return allowEnvFallback ? envFallback(options.project, options.fetchImpl) : null;
  const baseUrl = integration?.baseUrl ?? (allowEnvFallback ? envBase(providerId) : null);
  const username = integration?.username ?? (allowEnvFallback ? process.env.BITBUCKET_USERNAME ?? null : null);
  const provider = createGitProvider(providerConfig(providerId, owner, repo, token, username, baseUrl), options.fetchImpl);
  return {
    provider,
    providerId,
    token,
    username,
    owner,
    repo,
    baseUrl,
    defaultBaseBranch: integration?.defaultBaseBranch ?? "main",
  };
}

function providerConfig(
  id: GitProviderId,
  owner: string,
  repo: string,
  token: string,
  username: string | null,
  baseUrl: string | null,
) {
  if (id === "github") return { id, owner, repo, token, apiBaseUrl: baseUrl ?? undefined };
  if (id === "bitbucket-cloud") {
    return { id, workspace: owner, repo, token, username: username ?? undefined, apiBaseUrl: baseUrl ?? undefined };
  }
  return { id, baseUrl: baseUrl ?? "", projectKey: owner, repo, token };
}

function envOwner(id: GitProviderId): string | null {
  if (id === "github") return process.env.GITHUB_OWNER ?? null;
  if (id === "bitbucket-cloud") return process.env.BITBUCKET_WORKSPACE ?? null;
  return process.env.BITBUCKET_SERVER_PROJECT ?? null;
}

function envRepo(id: GitProviderId): string | null {
  if (id === "github") return process.env.GITHUB_REPO ?? null;
  if (id === "bitbucket-cloud") return process.env.BITBUCKET_REPO ?? null;
  return process.env.BITBUCKET_SERVER_REPO ?? null;
}

function envBase(id: GitProviderId): string | null {
  if (id === "github") return process.env.GITHUB_API_BASE_URL ?? null;
  if (id === "bitbucket-cloud") return process.env.BITBUCKET_API_BASE_URL ?? null;
  return process.env.BITBUCKET_SERVER_BASE_URL ?? null;
}

function envProvider(): GitProviderId | null {
  if (process.env.GITHUB_TOKEN) return "github";
  if (process.env.BITBUCKET_TOKEN) return "bitbucket-cloud";
  if (process.env.BITBUCKET_SERVER_TOKEN) return "bitbucket-server";
  return null;
}

function envToken(id: GitProviderId | null): string | null {
  if (id === "github") return process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? null;
  if (id === "bitbucket-cloud") return process.env.BITBUCKET_TOKEN ?? null;
  if (id === "bitbucket-server") return process.env.BITBUCKET_SERVER_TOKEN ?? null;
  return process.env.GITHUB_TOKEN ?? process.env.BITBUCKET_TOKEN ?? process.env.BITBUCKET_SERVER_TOKEN ?? null;
}

function envFallback(project: Project, fetchImpl?: typeof fetch): ResolvedGit | null {
  const env = process.env;
  if (project.gitProvider === "github" && env.GITHUB_TOKEN && env.GITHUB_OWNER && env.GITHUB_REPO) {
    const provider = createGitProvider(
      { id: "github", owner: env.GITHUB_OWNER, repo: env.GITHUB_REPO, token: env.GITHUB_TOKEN, apiBaseUrl: env.GITHUB_API_BASE_URL },
      fetchImpl,
    );
    return {
      provider,
      providerId: "github",
      token: env.GITHUB_TOKEN,
      username: null,
      owner: env.GITHUB_OWNER,
      repo: env.GITHUB_REPO,
      baseUrl: env.GITHUB_API_BASE_URL ?? null,
      defaultBaseBranch: "main",
    };
  }
  if (project.gitProvider === "bitbucket-cloud" && env.BITBUCKET_TOKEN && env.BITBUCKET_WORKSPACE && env.BITBUCKET_REPO) {
    const provider = createGitProvider(
      {
        id: "bitbucket-cloud",
        workspace: env.BITBUCKET_WORKSPACE,
        repo: env.BITBUCKET_REPO,
        token: env.BITBUCKET_TOKEN,
        username: env.BITBUCKET_USERNAME,
        apiBaseUrl: env.BITBUCKET_API_BASE_URL,
      },
      fetchImpl,
    );
    return {
      provider,
      providerId: "bitbucket-cloud",
      token: env.BITBUCKET_TOKEN,
      username: env.BITBUCKET_USERNAME ?? null,
      owner: env.BITBUCKET_WORKSPACE,
      repo: env.BITBUCKET_REPO,
      baseUrl: env.BITBUCKET_API_BASE_URL ?? null,
      defaultBaseBranch: "main",
    };
  }
  if (
    project.gitProvider === "bitbucket-server" &&
    env.BITBUCKET_SERVER_BASE_URL &&
    env.BITBUCKET_SERVER_TOKEN &&
    env.BITBUCKET_SERVER_PROJECT &&
    env.BITBUCKET_SERVER_REPO
  ) {
    const provider = createGitProvider(
      {
        id: "bitbucket-server",
        baseUrl: env.BITBUCKET_SERVER_BASE_URL,
        projectKey: env.BITBUCKET_SERVER_PROJECT,
        repo: env.BITBUCKET_SERVER_REPO,
        token: env.BITBUCKET_SERVER_TOKEN,
      },
      fetchImpl,
    );
    return {
      provider,
      providerId: "bitbucket-server",
      token: env.BITBUCKET_SERVER_TOKEN,
      username: null,
      owner: env.BITBUCKET_SERVER_PROJECT,
      repo: env.BITBUCKET_SERVER_REPO,
      baseUrl: env.BITBUCKET_SERVER_BASE_URL,
      defaultBaseBranch: "main",
    };
  }
  return null;
}
