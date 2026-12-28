import { z } from "zod";
import { AdapterConfigError } from "./git-provider.js";
import type { CardStatus, IssueTrackerId } from "./models.js";

export interface TrackedIssue {
  id: string;
  key: string | null;
  title: string;
  body: string;
  status: CardStatus;
  url: string | null;
}

export interface SyncReport {
  direction: "pull" | "push";
  created: number;
  updated: number;
  skipped: number;
}

export interface IssueTrackerAdapter {
  readonly id: IssueTrackerId;
  list(): Promise<TrackedIssue[]>;
  upsert(issue: TrackedIssue): Promise<TrackedIssue>;
  pull(): Promise<SyncReport>;
  push(issue: TrackedIssue): Promise<SyncReport>;
}

export interface JiraConfig {
  baseUrl: string;
  email: string;
  apiToken: string;
  projectKey: string;
}

const jiraIssueSchema = z.object({
  id: z.string(),
  key: z.string(),
  fields: z.object({
    summary: z.string(),
    description: z.unknown().optional(),
    status: z.object({ name: z.string() }),
  }),
});

const jiraSearchSchema = z.object({
  issues: z.array(jiraIssueSchema),
});

export function mapJiraStatus(name: string): CardStatus | null {
  const key = name.trim().toLowerCase();
  if (["to do", "todo", "backlog", "open", "selected for development"].includes(key)) return "backlog";
  if (["in progress", "in development", "doing"].includes(key)) return "in_progress";
  if (["in review", "review", "code review"].includes(key)) return "review";
  if (["done", "closed", "resolved"].includes(key)) return "done";
  return null;
}

export function mapCardStatusToJira(status: CardStatus): string {
  if (status === "backlog") return "To Do";
  if (status === "in_progress") return "In Progress";
  if (status === "review") return "In Review";
  return "Done";
}

function jiraDescriptionText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  const content = (value as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const record = node as { text?: unknown; content?: unknown };
    if (typeof record.text === "string") parts.push(record.text);
    if (Array.isArray(record.content)) record.content.forEach(walk);
  };
  content.forEach(walk);
  return parts.join("\n");
}

export class JiraIssueTracker implements IssueTrackerAdapter {
  readonly id = "jira" as const;
  private readonly baseUrl: string;
  private readonly email: string;
  private readonly apiToken: string;
  private readonly projectKey: string;

  constructor(
    config: JiraConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.baseUrl = config.baseUrl.trim().replace(/\/$/, "");
    this.email = config.email.trim();
    this.apiToken = config.apiToken.trim();
    this.projectKey = config.projectKey.trim();
    if (!this.baseUrl || !this.email || !this.apiToken || !this.projectKey) {
      throw new AdapterConfigError("Jira base URL, email, API token, and project key are required");
    }
  }

  searchUrl(): string {
    return `${this.baseUrl}/rest/api/3/search`;
  }

  async list(): Promise<TrackedIssue[]> {
    const response = await this.fetchImpl(this.searchUrl(), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        jql: `project = ${this.projectKey} ORDER BY updated DESC`,
        fields: ["summary", "description", "status"],
        maxResults: 50,
      }),
    });
    if (!response.ok) {
      throw new Error(`Jira search failed (${response.status})`);
    }
    const data = jiraSearchSchema.parse(await response.json());
    return data.issues.map((issue) => this.toIssue(issue));
  }

  async upsert(issue: TrackedIssue): Promise<TrackedIssue> {
    if (!issue.key) return this.create(issue);
    const response = await this.fetchImpl(`${this.baseUrl}/rest/api/3/issue/${issue.key}`, {
      method: "PUT",
      headers: this.headers(),
      body: JSON.stringify({
        fields: {
          summary: issue.title,
          description: {
            type: "doc",
            version: 1,
            content: [{ type: "paragraph", content: [{ type: "text", text: issue.body }] }],
          },
        },
      }),
    });
    if (!response.ok) throw new Error(`Jira update failed (${response.status})`);
    return issue;
  }

  async pull(): Promise<SyncReport> {
    const issues = await this.list();
    return { direction: "pull", created: 0, updated: issues.length, skipped: 0 };
  }

  async push(issue: TrackedIssue): Promise<SyncReport> {
    await this.upsert(issue);
    return { direction: "push", created: issue.key ? 0 : 1, updated: issue.key ? 1 : 0, skipped: 0 };
  }

  private async create(issue: TrackedIssue): Promise<TrackedIssue> {
    const response = await this.fetchImpl(`${this.baseUrl}/rest/api/3/issue`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        fields: {
          project: { key: this.projectKey },
          summary: issue.title,
          issuetype: { name: "Task" },
          description: {
            type: "doc",
            version: 1,
            content: [{ type: "paragraph", content: [{ type: "text", text: issue.body }] }],
          },
        },
      }),
    });
    if (!response.ok) throw new Error(`Jira create failed (${response.status})`);
    const created = z.object({ id: z.string(), key: z.string() }).parse(await response.json());
    return { ...issue, id: created.id, key: created.key };
  }

  private toIssue(issue: z.infer<typeof jiraIssueSchema>): TrackedIssue {
    return {
      id: issue.id,
      key: issue.key,
      title: issue.fields.summary,
      body: jiraDescriptionText(issue.fields.description),
      status: mapJiraStatus(issue.fields.status.name) ?? "backlog",
      url: `${this.baseUrl}/browse/${issue.key}`,
    };
  }

  private headers(): Record<string, string> {
    return {
      authorization: `Basic ${Buffer.from(`${this.email}:${this.apiToken}`).toString("base64")}`,
      accept: "application/json",
      "content-type": "application/json",
    };
  }
}
