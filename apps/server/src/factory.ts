import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import {
  fingerprintDiff,
  isProtectedBranch,
  httpsRemoteUrl,
  isSafeGitRemote,
  parseGitRemote,
  requiresApproval,
  sameGitRepository,
  RUNNER_PUSH_PROTOCOL_VERSION,
  type GuardrailPolicy,
  type Project,
} from "@viocode/core";
import type { AuthUser } from "./auth.js";
import type { SecretBox } from "./crypto.js";
import { defaultRemoteUrl, detectDefaultBaseBranch, gitCommitIdentity, pushBranch, readCheckoutRemote } from "./git-remote.js";
import { resolveShipGit } from "./git-resolve.js";
import type { RoomHub } from "./hub.js";
import { resolveUserWorkingDir } from "./local-paths.js";
import type { RunnerRegistry } from "./runner-registry.js";
import { assertCardIdleForPush, clearCardReadinessAfterDecision, NOT_READY_MESSAGE, publishPresentedCard } from "./review-ready.js";
import { StoreError, type Store } from "./store.js";
import type { WorktreeManager } from "./worktree-manager.js";

const exec = promisify(execFile);

export const OUTDATED_RUNNER_PUSH =
  "This runner is outdated and cannot push after approval. Copy the install command in Settings and rerun it on your computer.";

export const OFFLINE_RUNNER_PUSH =
  "No runner is connected for this account. Start viocode-runner on the machine that holds the card worktree, then approve again.";

export async function ensureApprovalRequest(options: {
  store: Store;
  cardId: string;
  policy: GuardrailPolicy;
  agentRunId?: string | null;
  requestedBy?: string | null;
  diffFingerprint?: string | null;
}): Promise<void> {
  const card = await options.store.getCard(options.cardId);
  if (!card) return;
  const needsPush = requiresApproval(options.policy, "push") || requiresApproval(options.policy, "open_pull_request");
  if (!needsPush) return;
  if (await options.store.getActiveCardRun(card.id)) return;
  const pending = await options.store.getPendingApproval(card.id);
  if (!pending && !card.reviewReady) return;
  const latest = pending ?? (await options.store.getLatestApproval(card.id));
  if (
    !pending &&
    latest &&
    (latest.status === "approved" || latest.status === "rejected") &&
    options.diffFingerprint &&
    latest.diffFingerprint &&
    latest.diffFingerprint === options.diffFingerprint &&
    latest.branchName === card.branchName &&
    (latest.status === "rejected" || Boolean(card.pullRequestNumber))
  ) {
    return;
  }
  await options.store.createApproval({
    projectId: card.projectId,
    cardId: card.id,
    roomId: card.roomId,
    agentRunId: options.agentRunId ?? null,
    requestedBy: options.requestedBy ?? null,
    branchName: card.branchName,
    diffFingerprint: options.diffFingerprint ?? null,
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
  runners?: RunnerRegistry;
  organizationId?: string;
  manual?: boolean;
}): Promise<{ card: Awaited<ReturnType<Store["getCard"]>>; approvalId: string; warning?: string }> {
  const card = await options.store.getCard(options.cardId);
  if (!card) throw new StoreError(404, "not_found", "Card not found.");
  await assertCardIdleForPush(options.store, card.id);
  let pending = await options.store.getPendingApproval(card.id);
  const latest = pending ?? (await options.store.getLatestApproval(card.id));
  const retryPullRequest = latest?.status === "approved" && !card.pullRequestNumber;
  const needsApproval = requiresApproval(options.policy, "push") || requiresApproval(options.policy, "open_pull_request");
  if (pending?.branchName && pending.branchName !== card.branchName) {
    throw new StoreError(409, "approval_mismatch", "This approval is tied to a different branch. Review the card and approve again.");
  }
  if (needsApproval && !pending && !card.reviewReady && !retryPullRequest && !options.manual) {
    throw new StoreError(409, "review_not_ready", NOT_READY_MESSAGE);
  }

  const agentId = options.agentId ?? (await latestAgentId(options.store, card.roomId, pending?.agentRunId ?? null));
  const room = await options.store.getRoom(card.roomId);
  const runnerRepo = room
    ? await resolveUserWorkingDir({
        store: options.store,
        userId: options.user.id,
        room,
        project: options.project,
        hosted: Boolean(options.hosted),
        forRunner: true,
      })
    : options.project.repoRoot;
  const localRepo = room
    ? await resolveUserWorkingDir({
        store: options.store,
        userId: options.user.id,
        room,
        project: options.project,
        hosted: Boolean(options.hosted),
        forRunner: false,
      })
    : options.project.repoRoot;

  const runnerUserId = options.hosted ? options.user.id : undefined;
  const runner = options.runners?.findOnline(options.organizationId ?? options.project.organizationId ?? undefined, runnerUserId) ?? null;
  const localWorktree =
    !options.hosted && localRepo ? options.worktrees.resolveWorktreePath(localRepo, card) : null;
  const localReady = Boolean(localWorktree && existsSync(localWorktree));
  const useRunner = Boolean(options.hosted || (!localReady && runner));
  if (needsApproval && !pending) {
    if (!localReady && !runner) {
      throw new StoreError(409, "approval_required", "Push and pull request are blocked until a person approves.");
    }
    pending = await options.store.createApproval({
      projectId: card.projectId,
      cardId: card.id,
      roomId: card.roomId,
      branchName: card.branchName,
      detail: "Worktree changes are ready. Approve Push and Open PR to publish the branch.",
    });
  }

  const checkoutRemote =
    (localRepo ? await readCheckoutRemote(localRepo) : null) ||
    (runnerRepo && !options.hosted ? await readCheckoutRemote(runnerRepo).catch(() => null) : null);
  let remoteUrl = checkoutRemote || options.project.gitRemote || null;
  if (remoteUrl && !isSafeGitRemote(remoteUrl)) {
    throw new StoreError(409, "invalid_remote", "The configured git remote is not a normal git remote.");
  }
  if (checkoutRemote && options.project.gitRemote && !sameGitRepository(checkoutRemote, options.project.gitRemote)) {
    throw new StoreError(409, "remote_mismatch", "The board git remote does not match this checkout's origin remote.");
  }

  const detectedBaseBranch = localRepo ? await detectDefaultBaseBranch(localRepo) : null;
  const gitPreview = await resolveShipGit({
    store: options.store,
    secretBox: options.secretBox,
    project: options.project,
    agentId,
    remoteUrl,
    fetchImpl: options.fetchImpl,
    allowEnvFallback: options.allowEnvFallback,
    detectedBaseBranch,
  });
  if (!remoteUrl && gitPreview.providerId && gitPreview.owner && gitPreview.repo) {
    remoteUrl = defaultRemoteUrl(gitPreview.providerId, gitPreview.owner, gitPreview.repo, gitPreview.baseUrl);
  }
  if (isProtectedBranch(card.branchName, gitPreview.defaultBaseBranch)) {
    throw new StoreError(409, "protected_branch", "Viocode will not push the default or base branch.");
  }

  if (useRunner) {
    if (!options.runners) throw new StoreError(409, "hosted_runner_required", OFFLINE_RUNNER_PUSH);
    if (!runner) throw new StoreError(409, "runner_offline", options.hosted ? OFFLINE_RUNNER_PUSH : "No runner is connected. Start viocode-runner on the machine that holds the card worktree.");
    if (runner.protocolVersion < RUNNER_PUSH_PROTOCOL_VERSION) {
      throw new StoreError(409, "runner_outdated", OUTDATED_RUNNER_PUSH);
    }
    if (runner.permissionLevel === "read") {
      throw new StoreError(409, "permission_denied", "This runner is set to the read permission level, so it will not push.");
    }
    if (!runnerRepo) {
      throw new StoreError(409, "not_configured", "This card needs a folder on your computer. Set your project folder in Settings.");
    }
    if (!options.runners.legacyRunnerAllowsPath(runner, runnerRepo)) {
      throw new StoreError(409, "runner_outdated", OUTDATED_RUNNER_PUSH);
    }
    const env = gitEnvForPush(gitPreview);
    try {
      const pushed = await options.runners.requestPush({
        runnerId: runner.id,
        cardId: card.id,
        repoPath: runnerRepo,
        branchName: card.branchName,
        worktreePath: card.worktreePath,
        remoteUrl: remoteUrl ?? "",
        defaultBaseBranch: gitPreview.defaultBaseBranch,
        commitMessage: card.title,
        diffFingerprint: pending?.diffFingerprint ?? null,
        env,
      });
      remoteUrl = pushed.remoteUrl || remoteUrl;
      if (pushed.defaultBaseBranch && !gitPreview.defaultBaseBranch) {
        gitPreview.defaultBaseBranch = pushed.defaultBaseBranch;
      } else if (pushed.defaultBaseBranch && !(await options.store.getGitIntegration(options.project.id))?.defaultBaseBranch) {
        gitPreview.defaultBaseBranch = pushed.defaultBaseBranch;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not push the card branch.";
      const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "push_failed";
      throw new StoreError(409, code, message);
    }
  } else {
    if (!localRepo) throw new StoreError(409, "not_configured", "Attach a local git repository first.");
    const worktreePath = options.worktrees.resolveWorktreePath(localRepo, card);
    if (!existsSync(worktreePath)) {
      throw new StoreError(409, "not_configured", "The card worktree does not exist yet.");
    }
    if (pending?.diffFingerprint) {
      const current = fingerprintDiff((await options.worktrees.diff(worktreePath)).unified);
      if (current !== pending.diffFingerprint) {
        throw new StoreError(409, "review_stale", "The worktree changed since this review. Review the new diff and approve again.");
      }
    }
    await commitWorktreeIfNeeded(worktreePath, card.title);
    const origin = await readCheckoutRemote(worktreePath) ?? await readCheckoutRemote(localRepo);
    if (!origin || !isSafeGitRemote(origin)) {
      throw new StoreError(409, "not_configured", "No git remote is configured for this project.");
    }
    if (remoteUrl && !sameGitRepository(remoteUrl, origin)) {
      throw new StoreError(409, "remote_mismatch", "The board git remote does not match this checkout's origin remote.");
    }
    remoteUrl = origin;
    await pushBranch({
      worktreePath,
      remoteUrl: gitPreview.token ? httpsRemoteUrl(origin) : origin,
      branchName: card.branchName,
      provider: gitPreview.providerId,
      token: gitPreview.token || null,
      username: gitPreview.username,
      bitbucketServerBaseUrl: gitPreview.baseUrl,
    });
  }

  const parsed = remoteUrl ? parseGitRemote(remoteUrl) : null;
  const git = await resolveShipGit({
    store: options.store,
    secretBox: options.secretBox,
    project: options.project,
    agentId,
    remoteUrl,
    fetchImpl: options.fetchImpl,
    allowEnvFallback: options.allowEnvFallback,
    detectedBaseBranch: gitPreview.defaultBaseBranch,
  });

  let warning: string | undefined;
  let pullNumber = card.pullRequestNumber;
  let pullUrl = card.pullRequestUrl;
  let pullState = card.pullRequestStatus;
  if (!git.provider) {
    warning = missingPullRequestSetup(git, parsed);
  } else {
    try {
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
      pullNumber = pull.number;
      pullUrl = pull.url;
      pullState = pull.state;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not open the pull request.";
      warning = classifyProviderError(message);
    }
  }

  let updated = await options.store.updateCard(card.id, {
    pullRequestUrl: pullUrl,
    pullRequestNumber: pullNumber,
    pullRequestStatus: pullState,
    status: card.status === "backlog" || card.status === "in_progress" ? "review" : card.status,
  });

  let approvalId = pending?.id ?? "";
  if (pending && pullNumber && pullUrl) {
    const decided = await options.store.decideApproval(pending.id, "approved", options.user.id, `Approved by ${options.user.displayName}.`);
    approvalId = decided.id;
    updated = (await clearCardReadinessAfterDecision({ store: options.store, hub: options.hub, cardId: card.id })) ?? updated;
  } else {
    await publishPresentedCard(options.store, options.hub, updated);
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

  const prBit = pullNumber && pullUrl ? ` Pull request ${pullNumber}: ${pullUrl}` : "";
  const warnBit = warning ? ` ${warning}` : "";
  const message = await options.store.addMessage({
    roomId: card.roomId,
    authorType: "system",
    authorId: "viocode",
    authorName: "Viocode",
    body: `${options.user.displayName} approved the push.${prBit}${warnBit}`.trim(),
  });
  options.hub.publish(card.roomId, { type: "message", message });
  const presented = (await options.store.getCard(card.id)) ?? updated;
  return { card: presented, approvalId, warning };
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
  await assertCardIdleForPush(options.store, card.id);
  const pending = await options.store.getPendingApproval(card.id);
  if (!pending) throw new StoreError(409, "conflict", "There is no pending approval for this card.");
  await options.store.decideApproval(pending.id, "rejected", options.user.id, options.detail ?? `Rejected by ${options.user.displayName}.`);
  await clearCardReadinessAfterDecision({ store: options.store, hub: options.hub, cardId: card.id });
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
  const agentId = await latestAgentId(options.store, card.roomId, (await options.store.getLatestApproval(card.id))?.agentRunId ?? null);
  const git = await resolveShipGit({
    store: options.store,
    secretBox: options.secretBox,
    project: options.project,
    agentId,
    remoteUrl: options.project.gitRemote,
    fetchImpl: options.fetchImpl,
    allowEnvFallback: options.allowEnvFallback,
  });
  if (!git.provider) throw new StoreError(409, "not_configured", "Git provider credentials are not configured.");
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

async function latestAgentId(store: Store, roomId: string, agentRunId: string | null): Promise<string | null> {
  const messages = await store.listMessages(roomId);
  const match = [...messages].reverse().find((message) => {
    if (message.authorType !== "agent") return false;
    if (agentRunId && message.agentRunId !== agentRunId) return false;
    return true;
  });
  return match?.authorId ?? null;
}

async function commitWorktreeIfNeeded(worktreePath: string, title: string): Promise<void> {
  const { stdout } = await exec("git", ["status", "--porcelain"], { cwd: worktreePath });
  if (!stdout.trim()) return;
  await exec("git", ["add", "-A"], { cwd: worktreePath });
  const identity = await gitCommitIdentity(worktreePath);
  await exec("git", ["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`, "commit", "-m", title], {
    cwd: worktreePath,
  });
}

function gitEnvForPush(git: Awaited<ReturnType<typeof resolveShipGit>>): Record<string, string> {
  const env: Record<string, string> = {};
  if (git.tokens.githubToken) env.GITHUB_TOKEN = git.tokens.githubToken;
  if (git.tokens.bitbucketToken) env.BITBUCKET_TOKEN = git.tokens.bitbucketToken;
  if (git.tokens.bitbucketServerToken) env.BITBUCKET_SERVER_TOKEN = git.tokens.bitbucketServerToken;
  if (git.tokens.bitbucketUsername) env.BITBUCKET_USERNAME = git.tokens.bitbucketUsername;
  if (git.tokens.bitbucketServerBaseUrl) env.BITBUCKET_SERVER_BASE_URL = git.tokens.bitbucketServerBaseUrl;
  if (git.username) env.BITBUCKET_USERNAME = git.username;
  if (git.baseUrl && git.providerId === "bitbucket-server") env.BITBUCKET_SERVER_BASE_URL = git.baseUrl;
  return env;
}

function missingPullRequestSetup(
  git: Awaited<ReturnType<typeof resolveShipGit>>,
  parsed: ReturnType<typeof parseGitRemote>,
): string {
  if (!git.token) {
    return "The branch was pushed with this machine's existing git credentials. Add a GitHub or Bitbucket token on the agent or in Board settings to open the pull request.";
  }
  if (!git.owner || !git.repo) {
    return parsed
      ? "The branch was pushed, but Viocode could not open a pull request because the repository owner or name is missing from Board Git settings."
      : "The branch was pushed, but Viocode could not tell which GitHub or Bitbucket repository to use. Set owner and repo in Board Git settings.";
  }
  return "The branch was pushed, but Git provider credentials are not configured, so the pull request was not opened.";
}

function classifyProviderError(message: string): string {
  const text = message.toLowerCase();
  if (text.includes("401") || text.includes("403") || text.includes("bad credentials") || text.includes("permission")) {
    return "The branch was pushed, but the token does not have permission to open or update the pull request.";
  }
  return `The branch was pushed, but the pull request could not be opened (${message}).`;
}
