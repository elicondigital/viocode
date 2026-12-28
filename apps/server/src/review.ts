import { existsSync } from "node:fs";
import {
  BitbucketCloudProvider,
  BitbucketServerProvider,
  GithubProvider,
  planChecks,
  previewDiff,
  type GitProvider,
  type GuardrailPolicy,
  type Project,
  type ReviewPayload,
} from "@viocode/core";
import type { Store } from "./store.js";
import type { WorktreeManager } from "./worktree-manager.js";

export async function buildReview(options: {
  store: Store;
  project: Project;
  cardId: string;
  policy: GuardrailPolicy;
  worktrees?: WorktreeManager;
}): Promise<ReviewPayload> {
  const card = await options.store.getCard(options.cardId);
  if (!card) throw new Error("Card not found");
  const events = await options.store.listGuardrailEvents(card.id);
  const comments = await options.store.listReviewComments(card.id);
  const base: ReviewPayload["guardrails"] = {
    budgets: options.policy.budgets,
    gates: options.policy.gates.requireHumanApproval,
    checks: planChecks(options.policy),
    events,
  };

  if (options.worktrees && options.project.repoRoot) {
    const worktreePath = options.worktrees.resolveWorktreePath(options.project.repoRoot, card);
    if (existsSync(worktreePath)) {
      try {
        const diff = await options.worktrees.diff(worktreePath);
        if (diff.files.length > 0) {
          return {
            source: "worktree",
            note: `Diff loaded from the card worktree at ${card.worktreePath}.`,
            pullRequest: null,
            files: diff.files,
            comments,
            guardrails: base,
          };
        }
      } catch {
        /* fall through to provider or preview */
      }
    }
  }

  const provider = providerFor(options.project);
  if (provider && card.pullRequestNumber) {
    try {
      const pull = await provider.getPullRequest(card.pullRequestNumber);
      const files = await provider.getDiff(card.pullRequestNumber);
      return {
        source: provider.id,
        note: `Diff loaded from ${provider.id}.`,
        pullRequest: {
          number: pull.number,
          title: pull.title,
          url: pull.url,
          state: pull.state,
        },
        files,
        comments,
        guardrails: base,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Provider request failed.";
      return {
        source: "preview",
        note: `Could not load the remote diff (${message}). Showing the local preview.`,
        pullRequest: card.pullRequestUrl
          ? { number: card.pullRequestNumber, title: card.title, url: card.pullRequestUrl, state: "open" }
          : null,
        files: previewDiff(card),
        comments,
        guardrails: base,
      };
    }
  }

  return {
    source: "preview",
    note: provider
      ? "No pull request number is set on this card. Showing the local preview."
      : "No Git provider credentials are configured. Showing the local preview.",
    pullRequest: null,
    files: previewDiff(card),
    comments,
    guardrails: base,
  };
}

function providerFor(project: Project): GitProvider | null {
  const env = process.env;
  if (project.gitProvider === "github" && env.GITHUB_TOKEN && env.GITHUB_OWNER && env.GITHUB_REPO) {
    return new GithubProvider({ owner: env.GITHUB_OWNER, repo: env.GITHUB_REPO, token: env.GITHUB_TOKEN });
  }
  if (
    project.gitProvider === "bitbucket-cloud" &&
    env.BITBUCKET_TOKEN &&
    env.BITBUCKET_WORKSPACE &&
    env.BITBUCKET_REPO
  ) {
    return new BitbucketCloudProvider({
      workspace: env.BITBUCKET_WORKSPACE,
      repo: env.BITBUCKET_REPO,
      token: env.BITBUCKET_TOKEN,
      username: env.BITBUCKET_USERNAME,
    });
  }
  if (
    project.gitProvider === "bitbucket-server" &&
    env.BITBUCKET_SERVER_BASE_URL &&
    env.BITBUCKET_SERVER_TOKEN &&
    env.BITBUCKET_SERVER_PROJECT &&
    env.BITBUCKET_SERVER_REPO
  ) {
    return new BitbucketServerProvider({
      baseUrl: env.BITBUCKET_SERVER_BASE_URL,
      projectKey: env.BITBUCKET_SERVER_PROJECT,
      repo: env.BITBUCKET_SERVER_REPO,
      token: env.BITBUCKET_SERVER_TOKEN,
    });
  }
  return null;
}
