import {
  evaluatePlan,
  summarizeEvaluation,
  type AgentRunStatus,
  type GuardrailPolicy,
  type Room,
} from "@viocode/core";
import type { AgentRegistry } from "./agents/registry.js";
import type { RoomHub } from "./hub.js";
import type { Store } from "./store.js";

const LOCAL_USER = { id: "local", name: "You" };

export function localUser(): { id: string; name: string } {
  return LOCAL_USER;
}

export async function startAgentRuns(options: {
  store: Store;
  hub: RoomHub;
  registry: AgentRegistry;
  policy: GuardrailPolicy;
  room: Room;
  prompt: string;
  adapterIds: string[];
  sync: boolean;
  streamDelayMs: number;
}): Promise<void> {
  const tasks = options.adapterIds.map((adapterId) => runAdapter(options, adapterId));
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
  },
  adapterId: string,
): Promise<void> {
  const adapter = options.registry.get(adapterId);
  if (!adapter) {
    const message = options.store.addMessage({
      roomId: options.room.id,
      authorType: "system",
      authorId: "viocode",
      authorName: "Viocode",
      body: `No adapter is registered for @${adapterId}.`,
    });
    options.hub.publish(options.room.id, { type: "message", message });
    return;
  }

  const run = options.store.createAgentRun({
    roomId: options.room.id,
    cardId: options.room.cardId,
    adapterId,
    prompt: options.prompt,
  });
  options.hub.publish(options.room.id, {
    type: "agent",
    runId: run.id,
    adapterId,
    event: { type: "status", status: "running" },
  });

  try {
    const result = await adapter.run(
      {
        prompt: options.prompt,
        roomId: options.room.id,
        cardId: options.room.cardId ?? undefined,
        streamDelayMs: options.streamDelayMs,
      },
      {
        emit: (event) => {
          options.hub.publish(options.room.id, { type: "agent", runId: run.id, adapterId, event });
        },
      },
    );

    let status: AgentRunStatus = result.status === "cancelled" ? "cancelled" : result.status;
    let summaryBody: string | null = null;
    if (result.plan) {
      const evaluation = evaluatePlan(options.policy, result.plan);
      for (const pathDecision of evaluation.paths) {
        options.store.addGuardrailEvent({
          agentRunId: run.id,
          cardId: options.room.cardId,
          kind: pathDecision.decision === "allow" ? "path_allowed" : "path_denied",
          decision: pathDecision.decision,
          subject: pathDecision.path,
          detail: pathDecision.reason,
        });
      }
      options.store.addGuardrailEvent({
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
        options.store.addGuardrailEvent({
          agentRunId: run.id,
          cardId: options.room.cardId,
          kind: "approval_required",
          decision: "hold",
          subject: evaluation.action,
          detail: `${evaluation.action} requires human approval.`,
        });
      }
      for (const check of evaluation.checks) {
        options.store.addGuardrailEvent({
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

    options.store.updateAgentRun(run.id, {
      status,
      output: result.output,
      stepCount: result.plan?.steps ?? 0,
      tokenCount: result.plan?.tokens ?? 0,
    });
    const message = options.store.addMessage({
      roomId: options.room.id,
      authorType: "agent",
      authorId: adapter.id,
      authorName: adapter.label,
      body: result.output || "The agent finished without output.",
      agentRunId: run.id,
    });
    options.hub.publish(options.room.id, { type: "message", message });
    if (summaryBody) {
      const summary = options.store.addMessage({
        roomId: options.room.id,
        authorType: "system",
        authorId: "guardrails",
        authorName: "Guardrails",
        body: summaryBody,
        agentRunId: run.id,
      });
      options.hub.publish(options.room.id, { type: "message", message: summary });
    }
    options.hub.publish(options.room.id, {
      type: "agent",
      runId: run.id,
      adapterId,
      event: { type: "done", status },
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Agent failed.";
    options.store.updateAgentRun(run.id, { status: "failed", output: detail });
    const message = options.store.addMessage({
      roomId: options.room.id,
      authorType: "system",
      authorId: "viocode",
      authorName: "Viocode",
      body: detail,
      agentRunId: run.id,
    });
    options.hub.publish(options.room.id, { type: "message", message });
    options.hub.publish(options.room.id, {
      type: "agent",
      runId: run.id,
      adapterId,
      event: { type: "error", message: detail },
    });
  }
}
