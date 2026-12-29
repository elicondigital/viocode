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
  const workInProgress = Boolean(await options.store.getActiveCardRun(card.id));
  const reviewReady = Boolean(card.reviewReady) || approval?.status === "pending";
  const base: ReviewPayload["guardrails"] = {
    budgets: options.policy.budgets,
    gates: options.policy.gates.requireHumanApproval,
    checks: planChecks(options.policy),
    events,
  };
  const extras = reviewExtras({
    comments,
    approval,
    canPush,
    guardrails: base,
    workInProgress,
    reviewReady,
    needsApproval,
    filesLength: 0,
    source: "preview",
    pullRequestNumber: card.pullRequestNumber,
  });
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
          if (!workInProgress) {
            await ensureApprovalRequest({
              store: options.store,
              cardId: card.id,
              policy: options.policy,
              diffFingerprint: fingerprintDiff(diff.unified),
            });
          }
          const approval = (await options.store.getPendingApproval(card.id)) ?? (await options.store.getLatestApproval(card.id));
          const latestCard = (await options.store.getCard(card.id)) ?? card;
          return {
            source: "worktree",
            note: workInProgress
              ? "Work is in progress. You can view the diff. Approval and push wait until the agent finishes."
              : `Diff loaded from the card worktree at ${card.worktreePath}.`,
            pullRequest: card.pullRequestNumber
              ? {
                  number: card.pullRequestNumber,
                  title: card.title,
                  url: card.pullRequestUrl ?? "",
                  state: (card.pullRequestStatus as "open" | "closed" | "merged") || "open",
                }
              : null,
            files: diff.files,
            ...reviewExtras({
              comments,
              approval,
              canPush: !needsApproval || (approval?.status === "approved" && Boolean(card.pullRequestNumber)),
              guardrails: base,
              workInProgress,
              reviewReady: Boolean(latestCard.reviewReady) || approval?.status === "pending",
              needsApproval,
              filesLength: diff.files.length,
              source: "worktree",
              pullRequestNumber: card.pullRequestNumber,
            }),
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
        if (!workInProgress) {
          await ensureApprovalRequest({
            store: options.store,
            cardId: card.id,
            policy: options.policy,
            diffFingerprint: fingerprintDiff(remote.unified),
          });
        }
        const approval = (await options.store.getPendingApproval(card.id)) ?? (await options.store.getLatestApproval(card.id));
        const latestCard = (await options.store.getCard(card.id)) ?? card;
        return {
          source: "worktree",
          note: workInProgress
            ? "Work is in progress. You can view the diff. Approval and push wait until the agent finishes."
            : `Diff loaded from a connected local runner for ${card.worktreePath}.`,
          pullRequest: card.pullRequestNumber
            ? {
                number: card.pullRequestNumber,
                title: card.title,
                url: card.pullRequestUrl ?? "",
                state: (card.pullRequestStatus as "open" | "closed" | "merged") || "open",
              }
            : null,
          files: remote.files,
          ...reviewExtras({
            comments,
            approval,
            canPush: !needsApproval || (approval?.status === "approved" && Boolean(card.pullRequestNumber)),
            guardrails: base,
            workInProgress,
            reviewReady: Boolean(latestCard.reviewReady) || approval?.status === "pending",
            needsApproval,
            filesLength: remote.files.length,
            source: "worktree",
            pullRequestNumber: card.pullRequestNumber,
          }),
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
    note: workInProgress
      ? "Work is in progress. You can view the diff. Approval and push wait until the agent finishes."
      : provider
        ? "No pull request number is set on this card. Showing the local preview."
        : "No Git provider credentials are configured. Showing the local preview.",
    pullRequest: null,
    files: previewDiff(card),
    ...extras,
  };
}

function reviewExtras(options: {
  comments: ReviewPayload["comments"];
  approval: ReviewPayload["approval"];
  canPush: boolean;
  guardrails: ReviewPayload["guardrails"];
  workInProgress: boolean;
  reviewReady: boolean;
  needsApproval: boolean;
  filesLength: number;
  source: ReviewPayload["source"];
  pullRequestNumber: number | null;
}): Pick<ReviewPayload, "comments" | "checks" | "approval" | "canPush" | "guardrails" | "workInProgress" | "reviewReady" | "canApprove" | "canManualPush"> {
  const pending = options.approval?.status === "pending";
  const retryPullRequest = options.approval?.status === "approved" && !options.pullRequestNumber;
  const canApprove =
    !options.workInProgress &&
    options.needsApproval &&
    (pending || retryPullRequest || (options.reviewReady && options.filesLength > 0 && options.source === "worktree" && !options.canPush));
  const canManualPush =
    !options.workInProgress &&
    !canApprove &&
    options.needsApproval &&
    options.filesLength > 0 &&
    options.source === "worktree" &&
    !options.canPush;
  return {
    comments: options.comments,
    checks: [],
    approval: options.approval,
    canPush: options.canPush,
    guardrails: options.guardrails,
    workInProgress: options.workInProgress,
    reviewReady: options.reviewReady,
    canApprove,
    canManualPush,
  };
}
