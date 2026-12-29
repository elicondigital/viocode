import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { requiresApproval, type GuardrailPolicy, type Project } from "@viocode/core";
import type { AuthUser } from "./auth.js";
import type { SecretBox } from "./crypto.js";
import { defaultRemoteUrl, pushBranch, resolvePushRemote } from "./git-remote.js";
import { resolveGitProvider } from "./git-resolve.js";
import type { RoomHub } from "./hub.js";
import { StoreError, type Store } from "./store.js";
import type { WorktreeManager } from "./worktree-manager.js";

const exec = promisify(execFile);

export async function ensureApprovalRequest(options: {
  store: Store;
  cardId: string;
  policy: GuardrailPolicy;
  agentRunId?: string | null;
  requestedBy?: string | null;
}): Promise<void> {
  const card = await options.store.getCard(options.cardId);
  if (!card) return;
  const needsPush = requiresApproval(options.policy, "push") || requiresApproval(options.policy, "open_pull_request");
  if (!needsPush) return;
  await options.store.createApproval({
    projectId: card.projectId,
    cardId: card.id,
    roomId: card.roomId,
    agentRunId: options.agentRunId ?? null,
    requestedBy: options.requestedBy ?? null,
    detail: "Worktree changes are ready. Approve Push and Open PR to publish the branch.",
  });
}

export async function approvePushAndPullRequest(options: {
  store: Store;
  hub: RoomHub;
  worktrees: WorktreeManager;
  secretBox: SecretBox;
  policy: GuardrailPolicy;
  project: Project;
  cardId: string;
  user: AuthUser;
  fetchImpl?: typeof fetch;
  agentId?: string | null;
  hosted?: boolean;
  allowEnvFallback?: boolean;
}): Promise<{ card: Awaited<ReturnType<Store["getCard"]>>; approvalId: string }> {
  const card = await options.store.getCard(options.cardId);
  if (!card) throw new StoreError(404, "not_found", "Card not found.");
  const pending = await options.store.getPendingApproval(card.id);
  const needsApproval = requiresApproval(options.policy, "push") || requiresApproval(options.policy, "open_pull_request");
  if (needsApproval && !pending) {
    throw new StoreError(409, "approval_required", "Push and pull request are blocked until a person approves.");
  }
  if (options.hosted) {
    throw new StoreError(
      409,
      "hosted_runner_required",
      "Hosted mode does not push from the control plane. Keep a runner connected on the machine that holds the worktree.",
    );
  }
  if (!options.project.repoRoot) throw new StoreError(409, "not_configured", "Attach a local git repository first.");
  const worktreePath = options.worktrees.resolveWorktreePath(options.project.repoRoot, card);
  if (!existsSync(worktreePath)) {
    throw new StoreError(409, "not_configured", "The card worktree does not exist yet.");
  }

  const git = await resolveGitProvider({
    store: options.store,
    secretBox: options.secretBox,
    project: options.project,
    agentId: options.agentId,
    fetchImpl: options.fetchImpl,
    allowEnvFallback: options.allowEnvFallback,
  });
  if (!git) throw new StoreError(409, "not_configured", "Git provider credentials are not configured.");

  await commitWorktreeIfNeeded(worktreePath, card.title);
  const remote = await resolvePushRemote(
    options.project.repoRoot,
    options.project.gitRemote ?? defaultRemoteUrl(git.providerId, git.owner, git.repo, git.baseUrl),
  );
  await pushBranch({
    worktreePath,
    remoteUrl: remote,
    branchName: card.branchName,
    provider: git.providerId,
    token: git.token,
    username: git.username,
  });

  const existing = card.pullRequestNumber
    ? await git.provider.getPullRequest(card.pullRequestNumber).catch(() => null)
    : await git.provider.findPullRequestByBranch(card.branchName);
  const pull = existing
    ? await git.provider.updatePullRequest(existing.number, {
        title: card.title,
        body: card.body || `Viocode card ${card.id}`,
      })
    : await git.provider.createPullRequest({
        title: card.title,
        body: card.body || `Viocode card ${card.id}`,
        sourceBranch: card.branchName,
        targetBranch: git.defaultBaseBranch,
      });

  const updated = await options.store.updateCard(card.id, {
    pullRequestUrl: pull.url,
    pullRequestNumber: pull.number,
    pullRequestStatus: pull.state,
    status: card.status === "backlog" || card.status === "in_progress" ? "review" : card.status,
  });

  let approvalId = pending?.id ?? "";
  if (pending) {
    const decided = await options.store.decideApproval(pending.id, "approved", options.user.id, `Approved by ${options.user.displayName}.`);
    approvalId = decided.id;
  }

  const runId = pending?.agentRunId ?? (await latestRunId(options.store, card.id));
  if (runId) {
    await options.store.addGuardrailEvent({
      agentRunId: runId,
      cardId: card.id,
      kind: "approval_granted",
      decision: "allow",
      subject: "push",
      detail: `${options.user.displayName} approved push and pull request.`,
    });
  }

  const message = await options.store.addMessage({
    roomId: card.roomId,
    authorType: "system",
    authorId: "viocode",
    authorName: "Viocode",
    body: `${options.user.displayName} approved the push. Pull request ${pull.number}: ${pull.url}`,
  });
  options.hub.publish(card.roomId, { type: "message", message });
  return { card: updated, approvalId };
}

export async function rejectPush(options: {
  store: Store;
  hub: RoomHub;
  cardId: string;
  user: AuthUser;
  detail?: string;
}): Promise<void> {
  const card = await options.store.getCard(options.cardId);
  if (!card) throw new StoreError(404, "not_found", "Card not found.");
  const pending = await options.store.getPendingApproval(card.id);
  if (!pending) throw new StoreError(409, "conflict", "There is no pending approval for this card.");
  await options.store.decideApproval(pending.id, "rejected", options.user.id, options.detail ?? `Rejected by ${options.user.displayName}.`);
  if (pending.agentRunId) {
    await options.store.addGuardrailEvent({
      agentRunId: pending.agentRunId,
      cardId: card.id,
      kind: "approval_rejected",
      decision: "deny",
      subject: "push",
      detail: `${options.user.displayName} rejected push and pull request.`,
    });
  }
  const message = await options.store.addMessage({
    roomId: card.roomId,
    authorType: "system",
    authorId: "viocode",
    authorName: "Viocode",
    body: `${options.user.displayName} rejected the push and pull request.`,
  });
  options.hub.publish(card.roomId, { type: "message", message });
}

export async function syncPullRequest(options: {
  store: Store;
  hub: RoomHub;
  secretBox: SecretBox;
  project: Project;
  cardId: string;
  fetchImpl?: typeof fetch;
  allowEnvFallback?: boolean;
}): Promise<{ comments: number; status: string | null }> {
  const card = await options.store.getCard(options.cardId);
  if (!card) throw new StoreError(404, "not_found", "Card not found.");
  if (!card.pullRequestNumber) throw new StoreError(409, "not_configured", "This card has no pull request yet.");
  const git = await resolveGitProvider({
    store: options.store,
    secretBox: options.secretBox,
    project: options.project,
    fetchImpl: options.fetchImpl,
    allowEnvFallback: options.allowEnvFallback,
  });
  if (!git) throw new StoreError(409, "not_configured", "Git provider credentials are not configured.");
  const pull = await git.provider.getPullRequest(card.pullRequestNumber);
  await options.store.updateCard(card.id, {
    pullRequestUrl: pull.url,
    pullRequestNumber: pull.number,
    pullRequestStatus: pull.state,
  });
  const remoteComments = await git.provider.listReviewComments(card.pullRequestNumber);
  let imported = 0;
  for (const comment of remoteComments) {
    const existing = await options.store.findReviewCommentByExternalId(card.id, comment.id);
    if (existing) continue;
    const body = comment.filePath
      ? `${comment.filePath}:${comment.line ?? 1}: ${comment.body}`
      : comment.body;
    const message = await options.store.addMessage({
      roomId: card.roomId,
      authorType: "system",
      authorId: "git-sync",
      authorName: comment.authorName,
      body: `PR comment from ${comment.authorName}: ${body}`,
    });
    options.hub.publish(card.roomId, { type: "message", message });
    await options.store.addReviewComment({
      cardId: card.id,
      roomId: card.roomId,
      filePath: comment.filePath ?? "pull-request",
      line: comment.line ?? 1,
      body: comment.body,
      authorName: comment.authorName,
      messageId: message.id,
      externalId: comment.id,
    });
    imported += 1;
  }
  const statusMessage = await options.store.addMessage({
    roomId: card.roomId,
    authorType: "system",
    authorId: "git-sync",
    authorName: "Viocode",
    body: `Synced pull request ${pull.number} (${pull.state}). Imported ${imported} comment${imported === 1 ? "" : "s"}.`,
  });
  options.hub.publish(card.roomId, { type: "message", message: statusMessage });
  return { comments: imported, status: pull.state };
}

async function latestRunId(store: Store, cardId: string): Promise<string | null> {
  const events = await store.listGuardrailEvents(cardId);
  return events[events.length - 1]?.agentRunId ?? null;
}

async function commitWorktreeIfNeeded(worktreePath: string, title: string): Promise<void> {
  const { stdout } = await exec("git", ["status", "--porcelain"], { cwd: worktreePath });
  if (!stdout.trim()) return;
  await exec("git", ["add", "-A"], { cwd: worktreePath });
  await exec("git", ["-c", "user.name=Viocode", "-c", "user.email=viocode@local", "commit", "-m", title], {
    cwd: worktreePath,
  });
}
