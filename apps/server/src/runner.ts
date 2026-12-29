import {
  cliCommandForAdapter,
  evaluatePlan,
  fingerprintDiff,
  isLocalCliAdapter,
  requiresApproval,
  createClaudeStreamParser,
  detectPermissionDenial,
  permissionDenialHint,
  redactSecretValues,
  requestedPermissionForJob,
  RUNNER_SELF_UPDATE_PROTOCOL_VERSION,
  secretValuesFromEnv,
  summarizeEvaluation,
  type AgentAdapter,
  type AgentProfile,
  type AgentRunStatus,
  type GuardrailPolicy,
  type Room,
} from "@viocode/core";
import type { AgentRegistry } from "./agents/registry.js";
import { aliasAdapterId } from "./agents/registry.js";
import type { RoomHub } from "./hub.js";
import type { MemoryStore } from "./memory.js";
import type { RunnerRegistry } from "./runner-registry.js";
import type { Store } from "./store.js";
import type { WorktreeManager } from "./worktree-manager.js";
import { composeAgentInstructions, MAX_AGENT_HOPS, mentionedAgentHandles } from "./agent-context.js";
import { composeRoomConversation } from "./room-history.js";
import { ensureApprovalRequest } from "./factory.js";
import { applyCardDirectives, parseCardDirectives, parseReviewReady, stripCardDirectives, stripReviewReady } from "./card-directives.js";
import { clearCardReadiness, markCardReady, publishPresentedCard } from "./review-ready.js";
import { parseMemoryDirectives, stripMemoryDirectives } from "./memory-directives.js";
import { tenantStorage } from "./tenant.js";
import { MISSING_CARD_FOLDER, OUTDATED_RUNNER, resolveUserWorkingDir, STALE_RUNNER_UPDATE } from "./local-paths.js";
import { AgentRunQueue, LiveRunProgress, agentRunQueueKey } from "./agent-run-queue.js";

const LOCAL_USER = { id: "local", name: "You" };

export function localUser(): { id: string; name: string } {
  return LOCAL_USER;
}

export interface RunTarget {
  adapterId: string;
  agent: AgentProfile | null;
  handle: string;
}

export async function startAgentRuns(options: {
  store: Store;
  hub: RoomHub;
  registry: AgentRegistry;
  policy: GuardrailPolicy;
  room: Room;
  prompt: string;
  targets: RunTarget[];
  sync: boolean;
  streamDelayMs: number;
  memory: MemoryStore;
  worktrees: WorktreeManager;
  materializeWorktrees: boolean;
  decryptEnv: (agentId: string) => Promise<Record<string, string>>;
  runners?: RunnerRegistry;
  organizationId?: string;
  userId?: string;
  hosted?: boolean;
  parentMessageId?: string | null;
  triggerMessageId?: string | null;
  hopDepth?: number;
  queue?: AgentRunQueue;
  progress?: LiveRunProgress;
}): Promise<void> {
  options.queue ??= new AgentRunQueue();
  options.progress ??= new LiveRunProgress();
  const runAll = () => Promise.all(options.targets.map((target) => runAdapter(options, target)));
  const tasks = options.organizationId
    ? [
        tenantStorage.run(
          {
            organization: {
              id: options.organizationId,
              name: "",
              slug: "",
              kind: "personal",
              inviteCode: null,
              createdByUserId: "",
              memberCount: 0,
              role: "member",
              createdAt: "",
              updatedAt: "",
            },
            role: "member",
          },
          runAll,
        ),
      ]
    : [runAll()];
  if (options.sync) await Promise.all(tasks);
  else {
    void Promise.all(tasks).catch((error: unknown) => {
      console.error("Agent run failed", error);
    });
  }
}

async function runAdapter(
  options: {
    store: Store;
    hub: RoomHub;
    registry: AgentRegistry;
    policy: GuardrailPolicy;
    room: Room;
    prompt: string;
    streamDelayMs: number;
    memory: MemoryStore;
    worktrees: WorktreeManager;
    materializeWorktrees: boolean;
    decryptEnv: (agentId: string) => Promise<Record<string, string>>;
    runners?: RunnerRegistry;
    organizationId?: string;
    userId?: string;
    hosted?: boolean;
    parentMessageId?: string | null;
    triggerMessageId?: string | null;
    hopDepth?: number;
    sync: boolean;
    queue?: AgentRunQueue;
    progress?: LiveRunProgress;
  },
  target: RunTarget,
): Promise<void> {
  const adapterId = aliasAdapterId(target.adapterId);
  const adapter = options.registry.get(adapterId);
  if (!adapter) {
    const message = await options.store.addMessage({
      roomId: options.room.id,
      authorType: "system",
      authorId: "viocode",
      authorName: "Viocode",
      body: `No adapter is registered for @${target.handle}.`,
      parentMessageId: options.parentMessageId ?? null,
    });
    options.hub.publish(options.room.id, { type: "message", message });
    return;
  }

  const queue = options.queue ?? new AgentRunQueue();
  const progress = options.progress ?? new LiveRunProgress();
  options.queue = queue;
  options.progress = progress;
  const queueKey = agentRunQueueKey(options.room.id, { agentId: target.agent?.id, handle: target.handle });
  const queued = queue.claim(queueKey);
  const displayName = target.agent?.name ?? adapter.label;
  let handedOff = false;
  try {
    const run = await options.store.createAgentRun({
      roomId: options.room.id,
      cardId: options.room.cardId,
      adapterId,
      prompt: options.prompt,
      status: queued ? "queued" : "running",
      handle: target.handle,
      name: displayName,
      parentMessageId: options.parentMessageId ?? null,
    });
    if (options.room.cardId) {
      await clearCardReadiness({ store: options.store, hub: options.hub, cardId: options.room.cardId });
    }
    options.hub.publish(options.room.id, {
      type: "agent",
      runId: run.id,
      adapterId,
      handle: target.handle,
      name: displayName,
      parentMessageId: options.parentMessageId ?? null,
      event: { type: "status", status: queued ? "queued" : "running" },
    });

    handedOff = true;
    await queue.enqueue(queueKey, async () => {
      if (!(await options.store.getRoom(options.room.id))) {
        await options.store.updateAgentRun(run.id, { status: "cancelled", output: "The room was deleted." }).catch(() => undefined);
        progress.clear(run.id);
        return;
      }
      if (queued) {
        await options.store.markAgentRunRunning(run.id);
        options.hub.publish(options.room.id, {
          type: "agent",
          runId: run.id,
          adapterId,
          handle: target.handle,
          name: displayName,
          parentMessageId: options.parentMessageId ?? null,
          event: { type: "status", status: "running" },
        });
      }
      await executeAdapterRun(options, target, adapterId, adapter, run.id, displayName, progress);
    });
  } finally {
    if (!handedOff) queue.release(queueKey);
  }
}

async function executeAdapterRun(
  options: {
    store: Store;
    hub: RoomHub;
    registry: AgentRegistry;
    policy: GuardrailPolicy;
    room: Room;
    prompt: string;
    streamDelayMs: number;
    memory: MemoryStore;
    worktrees: WorktreeManager;
    materializeWorktrees: boolean;
    decryptEnv: (agentId: string) => Promise<Record<string, string>>;
    runners?: RunnerRegistry;
    organizationId?: string;
    userId?: string;
    hosted?: boolean;
    parentMessageId?: string | null;
    triggerMessageId?: string | null;
    hopDepth?: number;
    sync: boolean;
    queue?: AgentRunQueue;
    progress?: LiveRunProgress;
  },
  target: RunTarget,
  adapterId: string,
  adapter: AgentAdapter,
  runId: string,
  displayName: string,
  progress: LiveRunProgress,
): Promise<void> {
  const run = { id: runId };
  const project = await options.store.getProject(options.room.projectId);
  const card = options.room.cardId ? await options.store.getCard(options.room.cardId) : null;
  const runnerUserId = options.hosted ? options.userId : undefined;
  const remoteRunner =
    isLocalCliAdapter(adapterId) && options.runners
      ? options.runners.findMatch(adapterId, null, options.organizationId, runnerUserId)
      : null;
  const runnerRepo = await resolveUserWorkingDir({
    store: options.store,
    userId: options.userId,
    room: options.room,
    project,
    hosted: Boolean(options.hosted),
    forRunner: true,
  });
  const localRepo = await resolveUserWorkingDir({
    store: options.store,
    userId: options.userId,
    room: options.room,
    project,
    hosted: Boolean(options.hosted),
    forRunner: false,
  });
  const effectiveRepo = remoteRunner ? runnerRepo : localRepo;
  if (options.hosted && isLocalCliAdapter(adapterId) && !remoteRunner) {
    if (!(await options.store.getRoom(options.room.id))) return;
    const detail =
      "No runner is connected for this account. Start viocode-runner on your machine and connect it to this workspace. Hosted mode does not run CLI agents on the server.";
    await options.store.updateAgentRun(run.id, { status: "failed", output: detail });
    const message = await options.store.addMessage({
      roomId: options.room.id,
      authorType: "system",
      authorId: "viocode",
      authorName: "Viocode",
      body: detail,
      agentRunId: run.id,
      parentMessageId: options.parentMessageId ?? null,
    });
    options.hub.publish(options.room.id, { type: "message", message });
    options.hub.publish(options.room.id, {
      type: "agent",
      runId: run.id,
      adapterId,
      handle: target.handle,
      name: target.agent?.name ?? adapter.label,
      parentMessageId: options.parentMessageId ?? null,
      event: { type: "error", message: detail },
    });
    progress.clear(run.id);
    if (options.room.cardId) {
      const finished = await options.store.getCard(options.room.cardId);
      if (finished) await publishPresentedCard(options.store, options.hub, finished);
    }
    return;
  }
  if (remoteRunner && card && !effectiveRepo) {
    await failRun(options, run.id, target, adapter, MISSING_CARD_FOLDER);
    progress.clear(run.id);
    return;
  }
  if (remoteRunner && options.runners && !options.runners.legacyRunnerAllowsPath(remoteRunner, effectiveRepo)) {
    await failRun(options, run.id, target, adapter, OUTDATED_RUNNER);
    progress.clear(run.id);
    return;
  }
  let cwd: string | undefined = !options.hosted && !remoteRunner && effectiveRepo ? effectiveRepo : undefined;
  if (!options.hosted && !remoteRunner && options.materializeWorktrees && effectiveRepo && card) {
    try {
      if (await options.worktrees.isGitRepo(effectiveRepo)) {
        cwd = await options.worktrees.ensureWorktree(effectiveRepo, card);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Could not create the card worktree.";
      const message = await options.store.addMessage({
        roomId: options.room.id,
        authorType: "system",
        authorId: "viocode",
        authorName: "Viocode",
        body: detail,
        agentRunId: run.id,
        parentMessageId: options.parentMessageId ?? null,
      });
      options.hub.publish(options.room.id, { type: "message", message });
    }
  }
  const composed = await composeAgentInstructions({
    store: options.store,
    memory: options.memory,
    agent: target.agent,
    prompt: options.prompt,
    projectId: options.room.projectId,
    organizationId: options.organizationId,
    room: options.room,
    card,
  });
  const conversation = await composeRoomConversation({
    store: options.store,
    room: options.room,
    organizationId: options.organizationId,
    triggerMessageId: options.triggerMessageId,
    parentMessageId: options.parentMessageId,
    fallbackBody: options.prompt,
  });
  const env = target.agent ? await options.decryptEnv(target.agent.id) : {};
  if (remoteRunner && remoteRunner.protocolVersion < RUNNER_SELF_UPDATE_PROTOCOL_VERSION) {
    const notice = await options.store.addMessage({
      roomId: options.room.id,
      authorType: "system",
      authorId: "viocode",
      authorName: "Viocode",
      body: STALE_RUNNER_UPDATE,
      agentRunId: run.id,
      parentMessageId: options.parentMessageId ?? null,
    });
    options.hub.publish(options.room.id, { type: "message", message: notice });
  }

  try {
    const dispatched = remoteRunner && options.runners
      ? await dispatchToRunner({
          runners: options.runners,
          runnerId: remoteRunner.id,
          adapterId,
          runId: run.id,
          room: options.room,
          card,
          projectRepo: effectiveRepo,
          prompt: conversation.prompt,
          instructions: composed.instructions,
          memories: composed.memories,
          env,
          hub: options.hub,
          handle: target.handle,
          name: target.agent?.name ?? adapter.label,
          parentMessageId: options.parentMessageId ?? null,
          progress,
        })
      : null;
    const local = dispatched
      ? null
      : await adapter.run(
          {
            prompt: conversation.prompt,
            roomId: options.room.id,
            roomKind: options.room.kind,
            cardId: options.room.cardId ?? undefined,
            cwd,
            streamDelayMs: options.streamDelayMs,
            instructions: composed.instructions,
            memories: composed.memories,
            env,
            model: target.agent?.model ?? undefined,
          },
          {
            emit: (event) => {
              if (event.type === "status" && event.text) progress.set(run.id, event.text);
              options.hub.publish(options.room.id, {
                type: "agent",
                runId: run.id,
                adapterId,
                handle: target.handle,
                name: target.agent?.name ?? adapter.label,
                parentMessageId: options.parentMessageId ?? null,
                event,
              });
            },
          },
        );
    const result = dispatched ?? local;
    if (!result) throw new Error("Agent run produced no result.");
    result.output = redactSecretValues(result.output, secretValuesFromEnv(env));
    if (!(await options.store.getRoom(options.room.id))) {
      progress.clear(run.id);
      return;
    }

    let status: AgentRunStatus = result.status === "cancelled" ? "cancelled" : result.status;
    let summaryBody: string | null = null;
    let approvalRequired = false;
    let approvalFingerprint: string | null = null;
    const realFiles = dispatched?.changedFiles ?? (cwd ? await options.worktrees.changedFiles(cwd) : []);
    const commitsAhead = !dispatched && cwd ? await options.worktrees.commitsAhead(cwd) : 0;
    const dispatchedDiff = dispatched?.unifiedDiff?.trim() ?? "";
    const hasReviewDiff = realFiles.length > 0 || commitsAhead > 0 || dispatchedDiff.length > 0;
    const cardWork = Boolean(options.room.cardId) && (realFiles.length > 0 || commitsAhead > 0);
    const gatedPush =
      cardWork && (requiresApproval(options.policy, "push") || requiresApproval(options.policy, "open_pull_request"));
    const plan = realFiles.length > 0 || cardWork
      ? {
          paths: realFiles,
          action: gatedPush ? "push" : (local?.plan?.action ?? "commit"),
          steps: local?.plan?.steps ?? Math.max(realFiles.length, 1),
          elapsedMs: local?.plan?.elapsedMs ?? 0,
          tokens: local?.plan?.tokens ?? 0,
        }
      : local?.plan;

    if (plan) {
      const evaluation = evaluatePlan(options.policy, plan);
      for (const pathDecision of evaluation.paths) {
        await options.store.addGuardrailEvent({
          agentRunId: run.id,
          cardId: options.room.cardId,
          kind: pathDecision.decision === "allow" ? "path_allowed" : "path_denied",
          decision: pathDecision.decision,
          subject: pathDecision.path,
          detail: pathDecision.reason,
        });
      }
      await options.store.addGuardrailEvent({
        agentRunId: run.id,
        cardId: options.room.cardId,
        kind: "budget",
        decision: evaluation.budget.ok ? "allow" : "deny",
        subject: "budget",
        detail: evaluation.budget.ok
          ? "Steps, time, and tokens are within budget."
          : `Budget exceeded: ${evaluation.budget.breaches.join(", ")}.`,
      });
      if (evaluation.approvalRequired) {
        approvalRequired = true;
        await options.store.addGuardrailEvent({
          agentRunId: run.id,
          cardId: options.room.cardId,
          kind: "approval_required",
          decision: "hold",
          subject: evaluation.action,
          detail: `${evaluation.action} requires human approval.`,
        });
        if (options.room.cardId) {
          const cached = dispatched ? options.runners?.cachedDiff(options.room.cardId) : null;
          const unified = cached?.unified ?? (cwd ? (await options.worktrees.diff(cwd)).unified : "");
          approvalFingerprint = unified ? fingerprintDiff(unified) : null;
        }
      }
      for (const check of evaluation.checks) {
        await options.store.addGuardrailEvent({
          agentRunId: run.id,
          cardId: options.room.cardId,
          kind: "check_required",
          decision: "hold",
          subject: check.name,
          detail: `Required check has not run: ${check.command}`,
        });
      }
      if (result.status === "succeeded") {
        status = evaluation.blocked ? "failed" : evaluation.approvalRequired ? "awaiting_approval" : "succeeded";
      }
      summaryBody = summarizeEvaluation(evaluation);
    }

    await options.store.updateAgentRun(run.id, {
      status,
      output: result.output,
      stepCount: plan?.steps ?? 0,
      tokenCount: plan?.tokens ?? 0,
    });
    const rawOutput = result.output || "The agent finished without output.";
    const privateDm = options.room.kind === "dm";
    if (
      options.room.cardId &&
      !privateDm &&
      result.status === "succeeded" &&
      status !== "failed" &&
      parseReviewReady(rawOutput) &&
      !(await options.store.getActiveCardRun(options.room.cardId)) &&
      hasReviewDiff &&
      (requiresApproval(options.policy, "push") || requiresApproval(options.policy, "open_pull_request"))
    ) {
      await markCardReady({ store: options.store, hub: options.hub, cardId: options.room.cardId });
    }
    if (options.room.cardId && hasReviewDiff) {
      const latestCard = await options.store.getCard(options.room.cardId);
      const needsApproval = requiresApproval(options.policy, "push") || requiresApproval(options.policy, "open_pull_request");
      if (latestCard?.reviewReady && (approvalRequired || needsApproval)) {
        const fingerprint =
          approvalFingerprint ??
          (dispatchedDiff
            ? fingerprintDiff(dispatchedDiff)
            : cwd
              ? fingerprintDiff((await options.worktrees.diff(cwd)).unified)
              : null);
        await ensureApprovalRequest({
          store: options.store,
          cardId: options.room.cardId,
          policy: options.policy,
          agentRunId: run.id,
          diffFingerprint: fingerprint,
        });
      }
    }
    const directives = parseMemoryDirectives(rawOutput);
    if (target.agent && !privateDm) {
      for (const directive of directives) {
        await options.memory.add({
          agentId: directive.tier === "collective" ? null : target.agent.id,
          organizationId: options.organizationId ?? project?.organizationId ?? null,
          projectId: options.room.projectId,
          scope: directive.tier === "collective" ? "project" : "agent",
          tier: directive.tier,
          text: directive.text,
          tags: ["directive"],
          sourceRoomId: options.room.id,
          sourceCardId: options.room.cardId,
          contributorType: "agent",
          contributorId: target.agent.id,
          contributorName: target.agent.name,
        });
      }
    }
    const afterMemory = stripMemoryDirectives(rawOutput, privateDm ? [] : directives);
    const cardDirectives = parseCardDirectives(rawOutput);
    const appliedCards = privateDm
      ? []
      : await applyCardDirectives({
          store: options.store,
          hub: options.hub,
          room: options.room,
          organizationId: options.organizationId ?? project?.organizationId ?? null,
          directives: cardDirectives,
        });
    const displayBody = stripReviewReady(stripCardDirectives(afterMemory, appliedCards));
    const message = await options.store.addMessage({
      roomId: options.room.id,
      authorType: "agent",
      authorId: target.agent?.id ?? adapter.id,
      authorName: target.agent?.name ?? adapter.label,
      body: displayBody,
      agentRunId: run.id,
      parentMessageId: options.parentMessageId ?? null,
    });
    options.hub.publish(options.room.id, { type: "message", message });
    if (detectPermissionDenial(`${result.output}\n${displayBody}`)) {
      const hint = permissionDenialHint({
        level: requestedPermissionForJob({
          cardId: options.room.cardId,
          roomKind: options.room.kind,
        }),
        localMax: remoteRunner?.permissionLevel ?? null,
        runnerOutdated: Boolean(remoteRunner && remoteRunner.protocolVersion < RUNNER_SELF_UPDATE_PROTOCOL_VERSION),
      });
      const denial = await options.store.addMessage({
        roomId: options.room.id,
        authorType: "system",
        authorId: "viocode",
        authorName: "Viocode",
        body: hint,
        agentRunId: run.id,
        parentMessageId: options.parentMessageId ?? null,
      });
      options.hub.publish(options.room.id, { type: "message", message: denial });
    }
    if (summaryBody) {
      const summary = await options.store.addMessage({
        roomId: options.room.id,
        authorType: "system",
        authorId: "guardrails",
        authorName: "Guardrails",
        body: summaryBody,
        agentRunId: run.id,
        parentMessageId: options.parentMessageId ?? null,
      });
      options.hub.publish(options.room.id, { type: "message", message: summary });
    }
    if (target.agent && displayBody.trim() && !privateDm) {
      await options.memory.add({
        agentId: target.agent.id,
        organizationId: options.organizationId ?? project?.organizationId ?? null,
        projectId: options.room.projectId,
        scope: "agent",
        tier: "memory",
        text: `Run ${run.id}: ${displayBody.slice(0, 500)}`,
        tags: ["run"],
        sourceRoomId: options.room.id,
        sourceCardId: options.room.cardId,
        contributorType: "agent",
        contributorId: target.agent.id,
        contributorName: target.agent.name,
      });
    }
    if (!privateDm) await delegateMentions(options, target, displayBody, message.id);
    options.hub.publish(options.room.id, {
      type: "agent",
      runId: run.id,
      adapterId,
      handle: target.handle,
      name: target.agent?.name ?? adapter.label,
      parentMessageId: options.parentMessageId ?? null,
      event: { type: "done", status },
    });
    progress.clear(run.id);
    if (options.room.cardId) {
      const finished = await options.store.getCard(options.room.cardId);
      if (finished) await publishPresentedCard(options.store, options.hub, finished);
    }
  } catch (error) {
    progress.clear(run.id);
    if (!(await options.store.getRoom(options.room.id))) return;
    if (!(await options.store.getAgentRun(run.id))) return;
    const detail = error instanceof Error ? error.message : "Agent failed.";
    await options.store.updateAgentRun(run.id, { status: "failed", output: detail });
    const message = await options.store.addMessage({
      roomId: options.room.id,
      authorType: "system",
      authorId: "viocode",
      authorName: "Viocode",
      body: detail,
      agentRunId: run.id,
      parentMessageId: options.parentMessageId ?? null,
    });
    options.hub.publish(options.room.id, { type: "message", message });
    options.hub.publish(options.room.id, {
      type: "agent",
      runId: run.id,
      adapterId,
      handle: target.handle,
      name: target.agent?.name ?? adapter.label,
      parentMessageId: options.parentMessageId ?? null,
      event: { type: "error", message: detail },
    });
    if (options.room.cardId) {
      const finished = await options.store.getCard(options.room.cardId);
      if (finished) await publishPresentedCard(options.store, options.hub, finished);
    }
  }
}

async function delegateMentions(
  options: {
    store: Store;
    hub: RoomHub;
    registry: AgentRegistry;
    policy: GuardrailPolicy;
    room: Room;
    sync: boolean;
    streamDelayMs: number;
    memory: MemoryStore;
    worktrees: WorktreeManager;
    materializeWorktrees: boolean;
    decryptEnv: (agentId: string) => Promise<Record<string, string>>;
    runners?: RunnerRegistry;
    organizationId?: string;
    userId?: string;
    hosted?: boolean;
    parentMessageId?: string | null;
    triggerMessageId?: string | null;
    hopDepth?: number;
  },
  target: RunTarget,
  body: string,
  triggerMessageId: string,
): Promise<void> {
  const hopDepth = options.hopDepth ?? 0;
  if (hopDepth >= MAX_AGENT_HOPS) return;
  const agents = await options.store.listAgents(options.organizationId);
  const handles = mentionedAgentHandles(body, agents, target.handle);
  if (handles.length === 0) return;
  const targets: RunTarget[] = [];
  for (const handle of handles) {
    const agent = agents.find((item) => item.handle === handle) ?? null;
    if (!agent) continue;
    targets.push({ adapterId: agent.provider, agent, handle: agent.handle });
  }
  if (targets.length === 0) return;
  await startAgentRuns({
    ...options,
    prompt: body,
    targets,
    triggerMessageId,
    hopDepth: hopDepth + 1,
  });
}

async function failRun(
  options: {
    store: Store;
    hub: RoomHub;
    room: Room;
    parentMessageId?: string | null;
  },
  runId: string,
  target: RunTarget,
  adapter: { id: string; label: string },
  detail: string,
): Promise<void> {
  if (!(await options.store.getRoom(options.room.id))) return;
  await options.store.updateAgentRun(runId, { status: "failed", output: detail });
  const message = await options.store.addMessage({
    roomId: options.room.id,
    authorType: "system",
    authorId: "viocode",
    authorName: "Viocode",
    body: detail,
    agentRunId: runId,
    parentMessageId: options.parentMessageId ?? null,
  });
  options.hub.publish(options.room.id, { type: "message", message });
  options.hub.publish(options.room.id, {
    type: "agent",
    runId,
    adapterId: target.adapterId,
    handle: target.handle,
    name: target.agent?.name ?? adapter.label,
    parentMessageId: options.parentMessageId ?? null,
    event: { type: "error", message: detail },
  });
  if (options.room.cardId) {
    const finished = await options.store.getCard(options.room.cardId);
    if (finished) await publishPresentedCard(options.store, options.hub, finished);
  }
}

async function dispatchToRunner(options: {
  runners: RunnerRegistry;
  runnerId: string;
  adapterId: string;
  runId: string;
  room: Room;
  card: { id: string; branchName: string; worktreePath: string } | null;
  projectRepo: string | null;
  prompt: string;
  instructions?: string;
  memories: string[];
  env: Record<string, string>;
  hub: RoomHub;
  handle: string;
  name: string;
  parentMessageId?: string | null;
  progress?: LiveRunProgress;
}): Promise<{ status: "succeeded" | "failed" | "cancelled"; output: string; changedFiles: string[]; unifiedDiff: string }> {
  const command = cliCommandForAdapter(options.adapterId);
  if (!command || command === "mock") {
    throw new Error(`Cannot dispatch ${options.adapterId} to a local runner.`);
  }
  const parser = command === "claude" ? createClaudeStreamParser() : null;
  const result = await options.runners.execute({
    runnerId: options.runnerId,
    runId: options.runId,
    roomId: options.room.id,
    cardId: options.card?.id ?? options.room.cardId,
    adapterId: options.adapterId,
    command,
    prompt: options.prompt,
    instructions: options.instructions,
    memories: options.memories,
    env: options.env,
    repoPath: options.projectRepo,
    branchName: options.card?.branchName ?? null,
    worktreePath: options.card?.worktreePath ?? null,
    roomKind: options.room.kind,
    requestedPermission: requestedPermissionForJob({
      cardId: options.card?.id ?? options.room.cardId,
      roomKind: options.room.kind,
    }),
    onChunk: (text) => {
      if (parser) {
        const progress = parser.push(text);
        if (!parser.streamed()) {
          if (!text.trimStart().startsWith("{")) {
            options.hub.publish(options.room.id, {
              type: "agent",
              runId: options.runId,
              adapterId: options.adapterId,
              handle: options.handle,
              name: options.name,
              parentMessageId: options.parentMessageId ?? null,
              event: { type: "token", text },
            });
          }
          return;
        }
        for (const item of progress) {
          options.progress?.set(options.runId, item.text);
          options.hub.publish(options.room.id, {
            type: "agent",
            runId: options.runId,
            adapterId: options.adapterId,
            handle: options.handle,
            name: options.name,
            parentMessageId: options.parentMessageId ?? null,
            event: { type: "status", status: "running", text: item.text },
          });
        }
        return;
      }
      options.hub.publish(options.room.id, {
        type: "agent",
        runId: options.runId,
        adapterId: options.adapterId,
        handle: options.handle,
        name: options.name,
        parentMessageId: options.parentMessageId ?? null,
        event: { type: "token", text },
      });
    },
  });
  if (parser) {
    const parsed = parser.finish(result.output);
    if (parsed.streamed && parsed.output.trim()) result.output = parsed.output;
    else {
      const fallback = createClaudeStreamParser();
      fallback.push(result.output);
      const recovered = fallback.finish(result.output);
      if (recovered.streamed && recovered.output.trim()) result.output = recovered.output;
    }
  }
  return { status: result.status, output: result.output, changedFiles: result.changedFiles, unifiedDiff: result.unifiedDiff };
}
