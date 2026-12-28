import { z } from "zod";
import type { ReviewFile } from "./diff.js";
import { parseBitbucketServerDiff, parseUnifiedDiff } from "./diff.js";
import type { GitProviderId, RemoteCheckStatus, RemoteReviewComment } from "./models.js";

export class AdapterConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdapterConfigError";
  }
}

export interface PullRequestSummary {
  id: string;
  number: number;
  title: string;
  url: string;
  state: "open" | "closed" | "merged";
  sourceBranch: string;
  targetBranch: string;
}

export interface CreatePullRequestInput {
  title: string;
  body: string;
  sourceBranch: string;
  targetBranch: string;
}

export interface UpdatePullRequestInput {
  title?: string;
  body?: string;
}

export interface GitProvider {
  readonly id: GitProviderId;
  getPullRequest(number: number): Promise<PullRequestSummary>;
  getDiff(number: number): Promise<ReviewFile[]>;
  createPullRequest(input: CreatePullRequestInput): Promise<PullRequestSummary>;
  updatePullRequest(number: number, input: UpdatePullRequestInput): Promise<PullRequestSummary>;
  findPullRequestByBranch(sourceBranch: string): Promise<PullRequestSummary | null>;
  listReviewComments(number: number): Promise<RemoteReviewComment[]>;
  listChecks(number: number): Promise<RemoteCheckStatus[]>;
}

export interface GithubConfig {
  owner: string;
  repo: string;
  token: string;
  apiBaseUrl?: string;
}

export interface BitbucketCloudConfig {
  workspace: string;
  repo: string;
  token: string;
  username?: string;
  apiBaseUrl?: string;
}

export interface BitbucketServerConfig {
  baseUrl: string;
  projectKey: string;
  repo: string;
  token: string;
}

type FetchLike = typeof fetch;

function requireText(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new AdapterConfigError(`${label} is required`);
  return trimmed;
}

async function readError(response: Response): Promise<string> {
  const text = await response.text();
  return text.slice(0, 400) || response.statusText;
}

const githubPullSchema = z.object({
  number: z.number(),
  title: z.string(),
  html_url: z.string(),
  state: z.enum(["open", "closed"]),
  merged_at: z.string().nullable(),
  head: z.object({ ref: z.string() }),
  base: z.object({ ref: z.string() }),
});

const githubFileSchema = z.object({
  filename: z.string(),
  status: z.string(),
  additions: z.number(),
  deletions: z.number(),
  patch: z.string().optional(),
});

function githubState(pull: z.infer<typeof githubPullSchema>): PullRequestSummary["state"] {
  if (pull.merged_at) return "merged";
  return pull.state;
}

function mapGithubStatus(status: string): ReviewFile["status"] {
  if (status === "added") return "added";
  if (status === "removed") return "deleted";
  if (status === "renamed") return "renamed";
  return "modified";
}

export class GithubProvider implements GitProvider {
  readonly id = "github" as const;
  private readonly owner: string;
  private readonly repo: string;
  private readonly token: string;
  private readonly apiBaseUrl: string;

  constructor(
    config: GithubConfig,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    this.owner = requireText(config.owner, "GitHub owner");
    this.repo = requireText(config.repo, "GitHub repo");
    this.token = requireText(config.token, "GitHub token");
    this.apiBaseUrl = (config.apiBaseUrl ?? "https://api.github.com").replace(/\/$/, "");
  }

  pullsUrl(): string {
    return `${this.apiBaseUrl}/repos/${this.owner}/${this.repo}/pulls`;
  }

  pullRequestUrl(number: number): string {
    return `${this.pullsUrl()}/${number}`;
  }

  async getPullRequest(number: number): Promise<PullRequestSummary> {
    const data = githubPullSchema.parse(await this.getJson(this.pullRequestUrl(number)));
    return {
      id: String(data.number),
      number: data.number,
      title: data.title,
      url: data.html_url,
      state: githubState(data),
      sourceBranch: data.head.ref,
      targetBranch: data.base.ref,
    };
  }

  async getDiff(number: number): Promise<ReviewFile[]> {
    const data = z.array(githubFileSchema).parse(
      await this.getJson(`${this.pullRequestUrl(number)}/files?per_page=100`),
    );
    return data.map((file) => {
      const parsed = file.patch ? parseUnifiedDiff(file.patch) : [];
      const hunks = parsed[0]?.hunks ?? [];
      return {
        path: file.filename,
        status: mapGithubStatus(file.status),
        additions: file.additions,
        deletions: file.deletions,
        hunks,
      };
    });
  }

  async createPullRequest(input: CreatePullRequestInput): Promise<PullRequestSummary> {
    const data = githubPullSchema.parse(
      await this.sendJson(this.pullsUrl(), {
        title: input.title,
        body: input.body,
        head: input.sourceBranch,
        base: input.targetBranch,
      }),
    );
    return this.toSummary(data);
  }

  async updatePullRequest(number: number, input: UpdatePullRequestInput): Promise<PullRequestSummary> {
    const data = githubPullSchema.parse(
      await this.sendJson(this.pullRequestUrl(number), { title: input.title, body: input.body }, "PATCH"),
    );
    return this.toSummary(data);
  }

  async findPullRequestByBranch(sourceBranch: string): Promise<PullRequestSummary | null> {
    const query = new URLSearchParams({
      state: "open",
      head: `${this.owner}:${sourceBranch}`,
      per_page: "10",
    });
    const rows = z.array(githubPullSchema).parse(await this.getJson(`${this.pullsUrl()}?${query.toString()}`));
    const match = rows.find((row) => row.head.ref === sourceBranch) ?? rows[0];
    return match ? this.toSummary(match) : null;
  }

  async listReviewComments(number: number): Promise<RemoteReviewComment[]> {
    const review = z
      .array(
        z.object({
          id: z.number(),
          body: z.string(),
          path: z.string().optional(),
          line: z.number().nullable().optional(),
          user: z.object({ login: z.string() }).nullable().optional(),
          created_at: z.string().optional(),
        }),
      )
      .parse(await this.getJson(`${this.pullRequestUrl(number)}/comments?per_page=100`));
    const issue = z
      .array(
        z.object({
          id: z.number(),
          body: z.string(),
          user: z.object({ login: z.string() }).nullable().optional(),
          created_at: z.string().optional(),
        }),
      )
      .parse(await this.getJson(`${this.apiBaseUrl}/repos/${this.owner}/${this.repo}/issues/${number}/comments?per_page=100`));
    return [
      ...review.map((item) => ({
        id: `review:${item.id}`,
        authorName: item.user?.login ?? "github",
        body: item.body,
        filePath: item.path ?? null,
        line: item.line ?? null,
        createdAt: item.created_at ?? null,
      })),
      ...issue.map((item) => ({
        id: `issue:${item.id}`,
        authorName: item.user?.login ?? "github",
        body: item.body,
        filePath: null,
        line: null,
        createdAt: item.created_at ?? null,
      })),
    ];
  }

  async listChecks(number: number): Promise<RemoteCheckStatus[]> {
    const pull = z
      .object({ head: z.object({ sha: z.string() }) })
      .parse(await this.getJson(this.pullRequestUrl(number)));
    const combined = z
      .object({
        statuses: z.array(
          z.object({
            context: z.string(),
            state: z.string(),
            target_url: z.string().nullable().optional(),
          }),
        ),
      })
      .parse(await this.getJson(`${this.apiBaseUrl}/repos/${this.owner}/${this.repo}/commits/${pull.head.sha}/status`));
    const runs = z
      .object({
        check_runs: z.array(
          z.object({
            name: z.string(),
            status: z.string(),
            conclusion: z.string().nullable(),
            html_url: z.string().nullable().optional(),
          }),
        ),
      })
      .parse(await this.getJson(`${this.apiBaseUrl}/repos/${this.owner}/${this.repo}/commits/${pull.head.sha}/check-runs`));
    return [
      ...combined.statuses.map((item) => ({
        name: item.context,
        status: item.state,
        conclusion: item.state,
        url: item.target_url ?? null,
      })),
      ...runs.check_runs.map((item) => ({
        name: item.name,
        status: item.status,
        conclusion: item.conclusion,
        url: item.html_url ?? null,
      })),
    ];
  }

  private toSummary(data: z.infer<typeof githubPullSchema>): PullRequestSummary {
    return {
      id: String(data.number),
      number: data.number,
      title: data.title,
      url: data.html_url,
      state: githubState(data),
      sourceBranch: data.head.ref,
      targetBranch: data.base.ref,
    };
  }

  private async getJson(url: string): Promise<unknown> {
    const response = await this.fetchImpl(url, { headers: this.headers() });
    if (!response.ok) throw new Error(`GitHub request failed (${response.status}): ${await readError(response)}`);
    return response.json() as Promise<unknown>;
  }

  private async sendJson(url: string, body: unknown, method = "POST"): Promise<unknown> {
    const response = await this.fetchImpl(url, {
      method,
      headers: { ...this.headers(), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`GitHub request failed (${response.status}): ${await readError(response)}`);
    return response.json() as Promise<unknown>;
  }

  private headers(): Record<string, string> {
    return {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${this.token}`,
      "user-agent": "viocode",
      "x-github-api-version": "2022-11-28",
    };
  }
}

const bitbucketPullSchema = z.object({
  id: z.number(),
  title: z.string(),
  state: z.string(),
  links: z.object({ html: z.object({ href: z.string() }).optional() }).optional(),
  source: z.object({ branch: z.object({ name: z.string() }) }),
  destination: z.object({ branch: z.object({ name: z.string() }) }),
});

function bitbucketState(state: string): PullRequestSummary["state"] {
  if (state === "MERGED" || state === "merged") return "merged";
  if (state === "DECLINED" || state === "SUPERSEDED" || state === "closed") return "closed";
  return "open";
}

export class BitbucketCloudProvider implements GitProvider {
  readonly id = "bitbucket-cloud" as const;
  private readonly workspace: string;
  private readonly repo: string;
  private readonly token: string;
  private readonly username: string | undefined;
  private readonly apiBaseUrl: string;

  constructor(
    config: BitbucketCloudConfig,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    this.workspace = requireText(config.workspace, "Bitbucket workspace");
    this.repo = requireText(config.repo, "Bitbucket repo");
    this.token = requireText(config.token, "Bitbucket token");
    this.username = config.username?.trim() || undefined;
    this.apiBaseUrl = (config.apiBaseUrl ?? "https://api.bitbucket.org/2.0").replace(/\/$/, "");
  }

  pullRequestUrl(number: number): string {
    return `${this.apiBaseUrl}/repositories/${this.workspace}/${this.repo}/pullrequests/${number}`;
  }

  async getPullRequest(number: number): Promise<PullRequestSummary> {
    const data = bitbucketPullSchema.parse(await this.getJson(this.pullRequestUrl(number)));
    return this.toSummary(data);
  }

  async getDiff(number: number): Promise<ReviewFile[]> {
    const response = await this.fetchImpl(`${this.pullRequestUrl(number)}/diff`, {
      headers: this.headers(),
    });
    if (!response.ok) {
      throw new Error(`Bitbucket request failed (${response.status}): ${await readError(response)}`);
    }
    return parseUnifiedDiff(await response.text());
  }

  async createPullRequest(input: CreatePullRequestInput): Promise<PullRequestSummary> {
    const url = `${this.apiBaseUrl}/repositories/${this.workspace}/${this.repo}/pullrequests`;
    const data = bitbucketPullSchema.parse(
      await this.sendJson(url, {
        title: input.title,
        description: input.body,
        source: { branch: { name: input.sourceBranch } },
        destination: { branch: { name: input.targetBranch } },
      }),
    );
    return this.toSummary(data);
  }

  async updatePullRequest(number: number, input: UpdatePullRequestInput): Promise<PullRequestSummary> {
    const data = bitbucketPullSchema.parse(
      await this.sendJson(this.pullRequestUrl(number), { title: input.title, description: input.body }, "PUT"),
    );
    return this.toSummary(data);
  }

  async findPullRequestByBranch(sourceBranch: string): Promise<PullRequestSummary | null> {
    const query = new URLSearchParams({
      q: `source.branch.name="${sourceBranch}" AND state="OPEN"`,
      pagelen: "10",
    });
    const data = z
      .object({ values: z.array(bitbucketPullSchema) })
      .parse(await this.getJson(`${this.apiBaseUrl}/repositories/${this.workspace}/${this.repo}/pullrequests?${query.toString()}`));
    const match = data.values.find((row) => row.source.branch.name === sourceBranch) ?? data.values[0];
    return match ? this.toSummary(match) : null;
  }

  async listReviewComments(number: number): Promise<RemoteReviewComment[]> {
    const data = z
      .object({
        values: z.array(
          z.object({
            id: z.number(),
            content: z.object({ raw: z.string() }).optional(),
            user: z.object({ display_name: z.string().optional(), nickname: z.string().optional() }).optional(),
            inline: z.object({ path: z.string().optional(), to: z.number().nullable().optional() }).optional(),
            created_on: z.string().optional(),
          }),
        ),
      })
      .parse(await this.getJson(`${this.pullRequestUrl(number)}/comments?pagelen=100`));
    return data.values.map((item) => ({
      id: `cloud:${item.id}`,
      authorName: item.user?.display_name ?? item.user?.nickname ?? "bitbucket",
      body: item.content?.raw ?? "",
      filePath: item.inline?.path ?? null,
      line: item.inline?.to ?? null,
      createdAt: item.created_on ?? null,
    }));
  }

  async listChecks(number: number): Promise<RemoteCheckStatus[]> {
    const pull = z
      .object({ source: z.object({ commit: z.object({ hash: z.string() }).optional() }).optional() })
      .parse(await this.getJson(this.pullRequestUrl(number)));
    const hash = pull.source?.commit?.hash;
    if (!hash) return [];
    const data = z
      .object({
        values: z.array(
          z.object({
            key: z.string().optional(),
            name: z.string().optional(),
            state: z.string(),
            url: z.string().nullable().optional(),
          }),
        ),
      })
      .parse(await this.getJson(`${this.apiBaseUrl}/repositories/${this.workspace}/${this.repo}/commit/${hash}/statuses`));
    return data.values.map((item) => ({
      name: item.name ?? item.key ?? "status",
      status: item.state,
      conclusion: item.state,
      url: item.url ?? null,
    }));
  }

  private toSummary(data: z.infer<typeof bitbucketPullSchema>): PullRequestSummary {
    return {
      id: String(data.id),
      number: data.id,
      title: data.title,
      url: data.links?.html?.href ?? this.pullRequestUrl(data.id),
      state: bitbucketState(data.state),
      sourceBranch: data.source.branch.name,
      targetBranch: data.destination.branch.name,
    };
  }

  private headers(): Record<string, string> {
    const authorization = this.username
      ? `Basic ${Buffer.from(`${this.username}:${this.token}`).toString("base64")}`
      : `Bearer ${this.token}`;
    return { authorization, accept: "application/json" };
  }

  private async getJson(url: string): Promise<unknown> {
    const response = await this.fetchImpl(url, { headers: this.headers() });
    if (!response.ok) {
      throw new Error(`Bitbucket request failed (${response.status}): ${await readError(response)}`);
    }
    return response.json() as Promise<unknown>;
  }

  private async sendJson(url: string, body: unknown, method = "POST"): Promise<unknown> {
    const response = await this.fetchImpl(url, {
      method,
      headers: { ...this.headers(), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`Bitbucket request failed (${response.status}): ${await readError(response)}`);
    }
    return response.json() as Promise<unknown>;
  }
}

const serverPullSchema = z.object({
  id: z.number(),
  title: z.string(),
  description: z.string().optional(),
  state: z.string(),
  version: z.number().optional(),
  links: z.object({ self: z.array(z.object({ href: z.string() })).optional() }).optional(),
  fromRef: z.object({ displayId: z.string(), latestCommit: z.string().optional() }),
  toRef: z.object({ displayId: z.string() }),
});

export class BitbucketServerProvider implements GitProvider {
  readonly id = "bitbucket-server" as const;
  private readonly baseUrl: string;
  private readonly projectKey: string;
  private readonly repo: string;
  private readonly token: string;

  constructor(
    config: BitbucketServerConfig,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    this.baseUrl = requireText(config.baseUrl, "Bitbucket Server base URL").replace(/\/$/, "");
    this.projectKey = requireText(config.projectKey, "Bitbucket project key");
    this.repo = requireText(config.repo, "Bitbucket repo");
    this.token = requireText(config.token, "Bitbucket Server token");
  }

  pullRequestUrl(number: number): string {
    return `${this.baseUrl}/rest/api/1.0/projects/${this.projectKey}/repos/${this.repo}/pull-requests/${number}`;
  }

  async getPullRequest(number: number): Promise<PullRequestSummary> {
    const data = serverPullSchema.parse(await this.getJson(this.pullRequestUrl(number)));
    return this.toSummary(data);
  }

  async getDiff(number: number): Promise<ReviewFile[]> {
    const response = await this.fetchImpl(`${this.pullRequestUrl(number)}/diff`, {
      headers: this.headers(),
    });
    if (!response.ok) {
      throw new Error(`Bitbucket Server request failed (${response.status}): ${await readError(response)}`);
    }
    const text = await response.text();
    if (text.trim().startsWith("{")) return parseBitbucketServerDiff(JSON.parse(text) as unknown);
    return parseUnifiedDiff(text);
  }

  async createPullRequest(input: CreatePullRequestInput): Promise<PullRequestSummary> {
    const url = `${this.baseUrl}/rest/api/1.0/projects/${this.projectKey}/repos/${this.repo}/pull-requests`;
    const data = serverPullSchema.parse(
      await this.sendJson(url, {
        title: input.title,
        description: input.body,
        fromRef: { id: `refs/heads/${input.sourceBranch}`, repository: { slug: this.repo, project: { key: this.projectKey } } },
        toRef: { id: `refs/heads/${input.targetBranch}`, repository: { slug: this.repo, project: { key: this.projectKey } } },
      }),
    );
    return this.toSummary(data);
  }

  async updatePullRequest(number: number, input: UpdatePullRequestInput): Promise<PullRequestSummary> {
    const current = serverPullSchema.parse(await this.getJson(this.pullRequestUrl(number)));
    const data = serverPullSchema.parse(
      await this.sendJson(
        this.pullRequestUrl(number),
        {
          version: current.version ?? 0,
          title: input.title ?? current.title,
          description: input.body ?? current.description ?? "",
        },
        "PUT",
      ),
    );
    return this.toSummary(data);
  }

  async findPullRequestByBranch(sourceBranch: string): Promise<PullRequestSummary | null> {
    const query = new URLSearchParams({
      direction: "OUTGOING",
      at: `refs/heads/${sourceBranch}`,
      state: "OPEN",
      limit: "10",
    });
    const data = z
      .object({ values: z.array(serverPullSchema) })
      .parse(
        await this.getJson(
          `${this.baseUrl}/rest/api/1.0/projects/${this.projectKey}/repos/${this.repo}/pull-requests?${query.toString()}`,
        ),
      );
    const match = data.values.find((row) => row.fromRef.displayId === sourceBranch) ?? data.values[0];
    return match ? this.toSummary(match) : null;
  }

  async listReviewComments(number: number): Promise<RemoteReviewComment[]> {
    const data = z
      .object({
        values: z.array(
          z.object({
            id: z.number(),
            action: z.string().optional(),
            comment: z
              .object({
                id: z.number().optional(),
                text: z.string().optional(),
                author: z.object({ displayName: z.string().optional(), name: z.string().optional() }).optional(),
                createdDate: z.number().optional(),
              })
              .optional(),
            commentAnchor: z.object({ path: z.string().optional(), line: z.number().optional() }).optional(),
          }),
        ),
      })
      .parse(await this.getJson(`${this.pullRequestUrl(number)}/activities?limit=100`));
    return data.values
      .filter((item) => item.comment?.text)
      .map((item) => ({
        id: `server:${item.comment?.id ?? item.id}`,
        authorName: item.comment?.author?.displayName ?? item.comment?.author?.name ?? "bitbucket",
        body: item.comment?.text ?? "",
        filePath: item.commentAnchor?.path ?? null,
        line: item.commentAnchor?.line ?? null,
        createdAt: item.comment?.createdDate ? new Date(item.comment.createdDate).toISOString() : null,
      }));
  }

  async listChecks(number: number): Promise<RemoteCheckStatus[]> {
    const pull = serverPullSchema.parse(await this.getJson(this.pullRequestUrl(number)));
    const commit = pull.fromRef.latestCommit;
    if (!commit) return [];
    const data = z
      .object({
        values: z.array(
          z.object({
            key: z.string().optional(),
            name: z.string().optional(),
            state: z.string(),
            url: z.string().nullable().optional(),
          }),
        ),
      })
      .parse(
        await this.getJson(
          `${this.baseUrl}/rest/build-status/1.0/commits/${commit}`,
        ),
      );
    return data.values.map((item) => ({
      name: item.name ?? item.key ?? "build",
      status: item.state,
      conclusion: item.state,
      url: item.url ?? null,
    }));
  }

  private toSummary(data: z.infer<typeof serverPullSchema>): PullRequestSummary {
    return {
      id: String(data.id),
      number: data.id,
      title: data.title,
      url: data.links?.self?.[0]?.href ?? this.pullRequestUrl(data.id),
      state: bitbucketState(data.state),
      sourceBranch: data.fromRef.displayId,
      targetBranch: data.toRef.displayId,
    };
  }

  private headers(): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, accept: "application/json" };
  }

  private async getJson(url: string): Promise<unknown> {
    const response = await this.fetchImpl(url, { headers: this.headers() });
    if (!response.ok) {
      throw new Error(`Bitbucket Server request failed (${response.status}): ${await readError(response)}`);
    }
    return response.json() as Promise<unknown>;
  }

  private async sendJson(url: string, body: unknown, method = "POST"): Promise<unknown> {
    const response = await this.fetchImpl(url, {
      method,
      headers: { ...this.headers(), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`Bitbucket Server request failed (${response.status}): ${await readError(response)}`);
    }
    return response.json() as Promise<unknown>;
  }
}

export type GitProviderConfig =
  | ({ id: "github" } & GithubConfig)
  | ({ id: "bitbucket-cloud" } & BitbucketCloudConfig)
  | ({ id: "bitbucket-server" } & BitbucketServerConfig);

export function createGitProvider(config: GitProviderConfig, fetchImpl?: FetchLike): GitProvider {
  if (config.id === "github") return new GithubProvider(config, fetchImpl);
  if (config.id === "bitbucket-cloud") return new BitbucketCloudProvider(config, fetchImpl);
  return new BitbucketServerProvider(config, fetchImpl);
}

export { GithubProvider as GitHubProvider };

export function createBitbucketProvider(
  config: ({ id: "bitbucket-cloud" } & BitbucketCloudConfig) | ({ id: "bitbucket-server" } & BitbucketServerConfig),
  fetchImpl?: FetchLike,
): GitProvider {
  return createGitProvider(config, fetchImpl);
}
