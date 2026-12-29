import { existsSync } from "node:fs";
import {
  fingerprintDiff,
  planChecks,
  previewDiff,
  requiresApproval,
  type GuardrailPolicy,
  type Project,
  type ReviewPayload,
} from "@viocode/core";
import { ensureApprovalRequest } from "./factory.js";
import type { SecretBox } from "./crypto.js";
import { resolveGitProvider } from "./git-resolve.js";
import type { Store } from "./store.js";
import type { RunnerRegistry } from "./runner-registry.js";
import type { WorktreeManager } from "./worktree-manager.js";
import { resolveUserWorkingDir } from "./local-paths.js";

export async function buildReview(options: {
  store: Store;
  project: Project;
  cardId: string;
  policy: GuardrailPolicy;
  worktrees?: WorktreeManager;
  secretBox?: SecretBox;
  fetchImpl?: typeof fetch;
  runners?: RunnerRegistry;
  organizationId?: string;
  userId?: string;
  hosted?: boolean;
  allowEnvFallback?: boolean;
}): Promise<ReviewPayload> {
  const card = await options.store.getCard(options.cardId);
  if (!card) throw new Error("Card not found");
  const events = await options.store.listGuardrailEvents(card.id);
  const comments = await options.store.listReviewComments(card.id);
  const approval = (await options.store.getPendingApproval(card.id)) ?? (await options.store.getLatestApproval(card.id));
  const needsApproval = requiresApproval(options.policy, "push") || requiresApproval(options.policy, "open_pull_request");
  const canPush = !needsApproval || (approval?.status === "approved" && Boolean(card.pullRequestNumber));
  const base: ReviewPayload["guardrails"] = {
    budgets: options.policy.budgets,
    gates: options.policy.gates.requireHumanApproval,
    checks: planChecks(options.policy),
    events,
  };
  const extras = { comments, checks: [] as ReviewPayload["checks"], approval, canPush, guardrails: base };
  const room = card.roomId ? await options.store.getRoom(card.roomId) : null;
  const localRepo = room
    ? await resolveUserWorkingDir({
        store: options.store,
        userId: options.userId,
        room,
        project: options.project,
        hosted: Boolean(options.hosted),
        forRunner: false,
      })
    : options.project.repoRoot;
  const runnerRepo = room
    ? await resolveUserWorkingDir({
        store: options.store,
        userId: options.userId,
        room,
        project: options.project,
        hosted: Boolean(options.hosted),
        forRunner: true,
      })
    : options.project.repoRoot;

  if (!options.hosted && options.worktrees && localRepo) {
    const worktreePath = options.worktrees.resolveWorktreePath(localRepo, card);
    if (existsSync(worktreePath)) {
      try {
        const diff = await options.worktrees.diff(worktreePath);
        if (diff.files.length > 0) {
          await ensureApprovalRequest({
            store: options.store,
            cardId: card.id,
            policy: options.policy,
            diffFingerprint: fingerprintDiff(diff.unified),
          });
          const approval = (await options.store.getPendingApproval(card.id)) ?? (await options.store.getLatestApproval(card.id));
          return {
            source: "worktree",
            note: `Diff loaded from the card worktree at ${card.worktreePath}.`,
            pullRequest: card.pullRequestNumber
              ? {
                  number: card.pullRequestNumber,
                  title: card.title,
                  url: card.pullRequestUrl ?? "",
                  state: (card.pullRequestStatus as "open" | "closed" | "merged") || "open",
                }
              : null,
            files: diff.files,
            ...extras,
            approval,
            canPush: !needsApproval || (approval?.status === "approved" && Boolean(card.pullRequestNumber)),
          };
        }
      } catch {
        /* fall through to runner, provider, or preview */
      }
    }
  }

  if (options.runners && runnerRepo) {
    try {
      const remote = await options.runners.requestDiff({
        cardId: card.id,
        repoPath: runnerRepo,
        branchName: card.branchName,
        worktreePath: card.worktreePath,
        organizationId: options.organizationId ?? options.project.organizationId ?? undefined,
        userId: options.userId,
      });
      if (remote && remote.files.length > 0) {
        await ensureApprovalRequest({
          store: options.store,
          cardId: card.id,
          policy: options.policy,
          diffFingerprint: fingerprintDiff(remote.unified),
        });
        const approval = (await options.store.getPendingApproval(card.id)) ?? (await options.store.getLatestApproval(card.id));
        return {
          source: "worktree",
          note: `Diff loaded from a connected local runner for ${card.worktreePath}.`,
          pullRequest: card.pullRequestNumber
            ? {
                number: card.pullRequestNumber,
                title: card.title,
                url: card.pullRequestUrl ?? "",
                state: (card.pullRequestStatus as "open" | "closed" | "merged") || "open",
              }
            : null,
          files: remote.files,
          ...extras,
          approval,
          canPush: !needsApproval || (approval?.status === "approved" && Boolean(card.pullRequestNumber)),
        };
      }
    } catch {
      /* fall through to provider or preview */
    }
  }

  const resolved =
    options.secretBox
      ? await resolveGitProvider({
          store: options.store,
          secretBox: options.secretBox,
          project: options.project,
          fetchImpl: options.fetchImpl,
          allowEnvFallback: options.allowEnvFallback,
        })
      : null;
  const provider = resolved?.provider ?? null;
  if (provider && card.pullRequestNumber) {
    try {
      const pull = await provider.getPullRequest(card.pullRequestNumber);
      const files = await provider.getDiff(card.pullRequestNumber);
      const checks = await provider.listChecks(card.pullRequestNumber).catch(() => []);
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
        ...extras,
        checks,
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
        ...extras,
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
    ...extras,
  };
}
