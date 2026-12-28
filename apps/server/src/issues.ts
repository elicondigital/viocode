import type { IssueTrackerAdapter, TrackedIssue } from "@viocode/core";
import type { Card } from "@viocode/core";
import type { Store } from "./store.js";

export function cardToIssue(card: Card): TrackedIssue {
  return {
    id: card.id,
    key: card.externalKey,
    title: card.title,
    body: card.body,
    status: card.status,
    url: null,
  };
}

export class NativeIssueTracker implements IssueTrackerAdapter {
  readonly id = "native";

  constructor(
    private readonly store: Store,
    private readonly projectId: string,
  ) {}

  async list(): Promise<TrackedIssue[]> {
    return (await this.store.listCards(this.projectId)).map(cardToIssue);
  }

  async upsert(issue: TrackedIssue): Promise<TrackedIssue> {
    const existing = await this.store.getCard(issue.id);
    if (!existing) {
      const created = await this.store.createCard({
        projectId: this.projectId,
        title: issue.title,
        body: issue.body,
        status: issue.status,
      });
      if (issue.key) await this.store.updateCard(created.id, { externalKey: issue.key });
      return cardToIssue((await this.store.getCard(created.id)) ?? created);
    }
    const updated = await this.store.updateCard(existing.id, {
      title: issue.title,
      body: issue.body,
      status: issue.status,
      externalKey: issue.key,
    });
    return cardToIssue(updated);
  }

  async pull() {
    const issues = await this.list();
    return { direction: "pull" as const, created: 0, updated: 0, skipped: issues.length };
  }

  async push(issue: TrackedIssue) {
    await this.upsert(issue);
    return { direction: "push" as const, created: 0, updated: 1, skipped: 0 };
  }
}
