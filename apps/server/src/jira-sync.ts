import { JiraIssueTracker } from "@viocode/core";
import { decryptSecret, type SecretBox } from "./crypto.js";
import { NativeIssueTracker } from "./issues.js";
import type { Store } from "./store.js";

export async function syncProjectTracker(options: {
  store: Store;
  secretBox: SecretBox;
  projectId: string;
  fetchImpl?: typeof fetch;
  allowEnvFallback?: boolean;
}): Promise<{ direction: "pull" | "push" | "bidirectional"; created: number; updated: number; skipped: number }> {
  const project = await options.store.getProject(options.projectId);
  if (!project) throw new Error("Project not found");
  if (project.issueTracker !== "jira") {
    const tracker = new NativeIssueTracker(options.store, project.id);
    const report = await tracker.pull();
    return { ...report, direction: "pull" };
  }
  const config = await options.store.getJiraConfig(project.id);
  if (!config?.enabled || !config.encryptedToken || !config.baseUrl || !config.projectKey) {
    const env = options.allowEnvFallback === false ? null : envJira();
    if (!env) {
      const error = new Error("Jira is not configured for this project.");
      (error as { status?: number; code?: string }).status = 409;
      (error as { status?: number; code?: string }).code = "not_configured";
      throw error;
    }
    return runJiraSync(options.store, project.id, env, "bidirectional", options.fetchImpl);
  }
  const token = decryptSecret(config.encryptedToken, options.secretBox.key);
  const trackerConfig = {
    baseUrl: config.baseUrl,
    email: config.email ?? undefined,
    apiToken: token,
    projectKey: config.projectKey,
    authMode: config.authMode,
    apiVersion: config.authMode === "bearer" && !config.email ? ("2" as const) : config.baseUrl.includes("atlassian.net") ? ("3" as const) : ("2" as const),
    jql: config.jqlFilter ?? undefined,
    statusMapping: config.statusMapping,
  };
  return runJiraSync(options.store, project.id, trackerConfig, config.syncDirection, options.fetchImpl);
}

export async function pushCardToJira(options: {
  store: Store;
  secretBox: SecretBox;
  cardId: string;
  comment?: string;
  fetchImpl?: typeof fetch;
  allowEnvFallback?: boolean;
}): Promise<void> {
  const card = await options.store.getCard(options.cardId);
  if (!card?.externalKey) return;
  const project = await options.store.getProject(card.projectId);
  if (!project || project.issueTracker !== "jira") return;
  const tracker = await trackerFor(options.store, options.secretBox, project.id, options.fetchImpl, options.allowEnvFallback);
  if (!tracker) return;
  const config = await options.store.getJiraConfig(project.id);
  if (config && config.syncDirection === "pull") return;
  await tracker.transition(card.externalKey, card.status);
  if (options.comment) await tracker.addComment(card.externalKey, options.comment);
}

async function runJiraSync(
  store: Store,
  projectId: string,
  config: ConstructorParameters<typeof JiraIssueTracker>[0],
  direction: "pull" | "push" | "bidirectional",
  fetchImpl?: typeof fetch,
): Promise<{ direction: "pull" | "push" | "bidirectional"; created: number; updated: number; skipped: number }> {
  const tracker = new JiraIssueTracker(config, fetchImpl ?? fetch);
  let created = 0;
  let updated = 0;
  let skipped = 0;
  if (direction === "pull" || direction === "bidirectional") {
    const issues = await tracker.list();
    for (const issue of issues) {
      if (!issue.key) {
        skipped += 1;
        continue;
      }
      const existing = await store.findCardByExternalKey(projectId, issue.key);
      if (!existing) {
        const card = await store.createCard({
          projectId,
          title: issue.title,
          body: issue.body,
          status: issue.status,
        });
        await store.updateCard(card.id, {
          externalKey: issue.key,
          externalTracker: "jira",
          externalUrl: issue.url,
        });
        created += 1;
      } else {
        await store.updateCard(existing.id, {
          title: issue.title,
          body: issue.body,
          status: issue.status,
          externalKey: issue.key,
          externalTracker: "jira",
          externalUrl: issue.url,
        });
        updated += 1;
      }
    }
  }
  if (direction === "push" || direction === "bidirectional") {
    const cards = await store.listCards(projectId);
    for (const card of cards) {
      if (!card.externalKey) {
        skipped += 1;
        continue;
      }
      await tracker.transition(card.externalKey, card.status);
      updated += 1;
    }
  }
  await store.markJiraSynced(projectId);
  return { direction, created, updated, skipped };
}

async function trackerFor(
  store: Store,
  secretBox: SecretBox,
  projectId: string,
  fetchImpl?: typeof fetch,
  allowEnvFallback?: boolean,
): Promise<JiraIssueTracker | null> {
  const config = await store.getJiraConfig(projectId);
  if (config?.enabled && config.encryptedToken && config.baseUrl && config.projectKey) {
    return new JiraIssueTracker(
      {
        baseUrl: config.baseUrl,
        email: config.email ?? undefined,
        apiToken: decryptSecret(config.encryptedToken, secretBox.key),
        projectKey: config.projectKey,
        authMode: config.authMode,
        apiVersion: config.authMode === "bearer" && !config.email ? "2" : config.baseUrl.includes("atlassian.net") ? "3" : "2",
        jql: config.jqlFilter ?? undefined,
        statusMapping: config.statusMapping,
      },
      fetchImpl ?? fetch,
    );
  }
  if (allowEnvFallback === false) return null;
  const env = envJira();
  return env ? new JiraIssueTracker(env, fetchImpl ?? fetch) : null;
}

function envJira(): ConstructorParameters<typeof JiraIssueTracker>[0] | null {
  const baseUrl = process.env.JIRA_BASE_URL;
  const email = process.env.JIRA_EMAIL;
  const apiToken = process.env.JIRA_API_TOKEN;
  const projectKey = process.env.JIRA_PROJECT_KEY;
  if (!baseUrl || !apiToken || !projectKey) return null;
  return {
    baseUrl,
    email,
    apiToken,
    projectKey,
    authMode: email ? "basic" : "bearer",
    apiVersion: baseUrl.includes("atlassian.net") ? "3" : "2",
  };
}
