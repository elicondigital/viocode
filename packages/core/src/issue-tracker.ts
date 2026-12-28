import { z } from "zod";
import { AdapterConfigError } from "./git-provider.js";
import type { CardStatus, IssueTrackerId, JiraAuthMode } from "./models.js";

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
  email?: string;
  apiToken: string;
  projectKey: string;
  authMode?: JiraAuthMode;
  apiVersion?: "2" | "3";
  jql?: string;
  statusMapping?: Record<string, string>;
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

const jiraTransitionSchema = z.object({
  transitions: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      to: z.object({ name: z.string() }).optional(),
    }),
  ),
});

export const DEFAULT_JIRA_STATUS_MAPPING: Record<CardStatus, string> = {
  backlog: "To Do",
  in_progress: "In Progress",
  review: "In Review",
  done: "Done",
};

export function mapJiraStatus(name: string, mapping?: Record<string, string>): CardStatus | null {
  if (mapping) {
    const wanted = name.trim().toLowerCase();
    for (const [cardStatus, jiraName] of Object.entries(mapping)) {
      if (jiraName.trim().toLowerCase() === wanted) {
        if (cardStatus === "backlog" || cardStatus === "in_progress" || cardStatus === "review" || cardStatus === "done") {
          return cardStatus;
        }
      }
    }
  }
  const key = name.trim().toLowerCase();
  if (["to do", "todo", "backlog", "open", "selected for development"].includes(key)) return "backlog";
  if (["in progress", "in development", "doing"].includes(key)) return "in_progress";
  if (["in review", "review", "code review"].includes(key)) return "review";
  if (["done", "closed", "resolved"].includes(key)) return "done";
  return null;
}

export function mapCardStatusToJira(status: CardStatus, mapping?: Record<string, string>): string {
  const mapped = mapping?.[status]?.trim();
  if (mapped) return mapped;
  return DEFAULT_JIRA_STATUS_MAPPING[status];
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

function adfDescription(text: string): unknown {
  return {
    type: "doc",
    version: 1,
    content: [{ type: "paragraph", content: [{ type: "text", text: text || " " }] }],
  };
}

export class JiraIssueTracker implements IssueTrackerAdapter {
  readonly id = "jira" as const;
  private readonly baseUrl: string;
  private readonly email: string;
  private readonly apiToken: string;
  private readonly projectKey: string;
  private readonly authMode: JiraAuthMode;
  private readonly apiVersion: "2" | "3";
  private readonly jql: string;
  private readonly statusMapping: Record<string, string>;

  constructor(
    config: JiraConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.baseUrl = config.baseUrl.trim().replace(/\/$/, "");
    this.email = config.email?.trim() ?? "";
    this.apiToken = config.apiToken.trim();
    this.projectKey = config.projectKey.trim();
    this.authMode = config.authMode ?? (this.email ? "basic" : "bearer");
    this.apiVersion = config.apiVersion ?? (this.authMode === "bearer" && !this.email ? "2" : "3");
    this.jql = config.jql?.trim() || `project = ${this.projectKey} ORDER BY updated DESC`;
    this.statusMapping = { ...DEFAULT_JIRA_STATUS_MAPPING, ...(config.statusMapping ?? {}) };
    if (!this.baseUrl || !this.apiToken || !this.projectKey) {
      throw new AdapterConfigError("Jira base URL, API token, and project key are required");
    }
    if (this.authMode === "basic" && !this.email) {
      throw new AdapterConfigError("Jira email or username is required for Basic auth");
    }
  }

  searchUrl(): string {
    return `${this.baseUrl}/rest/api/${this.apiVersion}/search`;
  }

  issueUrl(key: string): string {
    return `${this.baseUrl}/rest/api/${this.apiVersion}/issue/${key}`;
  }

  async list(): Promise<TrackedIssue[]> {
    const response = await this.fetchImpl(this.searchUrl(), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        jql: this.jql,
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
    const response = await this.fetchImpl(this.issueUrl(issue.key), {
      method: "PUT",
      headers: this.headers(),
      body: JSON.stringify({
        fields: {
          summary: issue.title,
          description: this.descriptionPayload(issue.body),
        },
      }),
    });
    if (!response.ok) throw new Error(`Jira update failed (${response.status})`);
    await this.transition(issue.key, issue.status);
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

  async addComment(key: string, body: string): Promise<void> {
    const payload =
      this.apiVersion === "3"
        ? { body: adfDescription(body) }
        : { body };
    const response = await this.fetchImpl(`${this.issueUrl(key)}/comment`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error(`Jira comment failed (${response.status})`);
  }

  async transition(key: string, status: CardStatus): Promise<void> {
    const target = mapCardStatusToJira(status, this.statusMapping);
    const listed = await this.fetchImpl(`${this.issueUrl(key)}/transitions`, { headers: this.headers() });
    if (!listed.ok) throw new Error(`Jira transitions failed (${listed.status})`);
    const data = jiraTransitionSchema.parse(await listed.json());
    const match =
      data.transitions.find((item) => item.to?.name.toLowerCase() === target.toLowerCase()) ??
      data.transitions.find((item) => item.name.toLowerCase() === target.toLowerCase());
    if (!match) return;
    const response = await this.fetchImpl(`${this.issueUrl(key)}/transitions`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ transition: { id: match.id } }),
    });
    if (!response.ok) throw new Error(`Jira transition failed (${response.status})`);
  }

  private async create(issue: TrackedIssue): Promise<TrackedIssue> {
    const response = await this.fetchImpl(`${this.baseUrl}/rest/api/${this.apiVersion}/issue`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        fields: {
          project: { key: this.projectKey },
          summary: issue.title,
          issuetype: { name: "Task" },
          description: this.descriptionPayload(issue.body),
        },
      }),
    });
    if (!response.ok) throw new Error(`Jira create failed (${response.status})`);
    const created = z.object({ id: z.string(), key: z.string() }).parse(await response.json());
    return { ...issue, id: created.id, key: created.key, url: `${this.baseUrl}/browse/${created.key}` };
  }

  private descriptionPayload(body: string): unknown {
    return this.apiVersion === "3" ? adfDescription(body) : body;
  }

  private toIssue(issue: z.infer<typeof jiraIssueSchema>): TrackedIssue {
    return {
      id: issue.id,
      key: issue.key,
      title: issue.fields.summary,
      body: jiraDescriptionText(issue.fields.description),
      status: mapJiraStatus(issue.fields.status.name, this.statusMapping) ?? "backlog",
      url: `${this.baseUrl}/browse/${issue.key}`,
    };
  }

  private headers(): Record<string, string> {
    const authorization =
      this.authMode === "bearer"
        ? `Bearer ${this.apiToken}`
        : `Basic ${Buffer.from(`${this.email}:${this.apiToken}`).toString("base64")}`;
    return {
      authorization,
      accept: "application/json",
      "content-type": "application/json",
    };
  }
}

export { JiraIssueTracker as JiraIssueTrackerAdapter };
