import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { GUARDED_ACTIONS, type GuardedAction } from "./models.js";

const checkSchema = z.object({
  name: z.string().trim().min(1).max(80),
  command: z.string().trim().min(1).max(500),
});

export const guardrailPolicySchema = z.object({
  version: z.literal(1),
  paths: z.object({
    allow: z.array(z.string().min(1)).default([]),
    deny: z.array(z.string().min(1)).default([]),
  }),
  checks: z
    .object({
      required: z.array(checkSchema).default([]),
    })
    .default({ required: [] }),
  budgets: z.object({
    maxSteps: z.number().int().positive(),
    maxMinutes: z.number().positive(),
    maxTokens: z.number().int().positive(),
  }),
  gates: z
    .object({
      requireHumanApproval: z.array(z.enum(GUARDED_ACTIONS)).default([]),
    })
    .default({ requireHumanApproval: [] }),
});

export type GuardrailPolicy = z.infer<typeof guardrailPolicySchema>;

export interface PathDecision {
  path: string;
  decision: "allow" | "deny";
  reason: string;
}

export interface BudgetUsage {
  steps: number;
  elapsedMs: number;
  tokens: number;
}

export interface BudgetDecision {
  ok: boolean;
  breaches: Array<"steps" | "minutes" | "tokens">;
}

export interface CheckPlan {
  name: string;
  command: string;
  status: "pending";
}

export function parseGuardrails(source: string): GuardrailPolicy {
  const raw: unknown = parseYaml(source);
  return guardrailPolicySchema.parse(raw);
}

export function loadGuardrailFile(filePath: string): GuardrailPolicy {
  return parseGuardrails(readFileSync(filePath, "utf8"));
}

export function normalizeRepoPath(input: string): string | null {
  const raw = input.replace(/\\/g, "/").replace(/\0/g, "").trim();
  if (!raw || raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return null;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  if (parts.length === 0) return null;
  return parts.join("/");
}

function segmentRegex(glob: string): RegExp {
  let source = "";
  for (const char of glob) {
    if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else if ("\\^$+?.()|[]{}".includes(char)) source += `\\${char}`;
    else source += char;
  }
  return new RegExp(`^${source}$`);
}

function matchParts(pattern: string[], parts: string[]): boolean {
  if (pattern.length === 0) return parts.length === 0;
  const [head, ...rest] = pattern;
  if (head === undefined) return false;
  if (head === "**") {
    if (rest.length === 0) return true;
    for (let index = 0; index <= parts.length; index += 1) {
      if (matchParts(rest, parts.slice(index))) return true;
    }
    return false;
  }
  if (parts.length === 0) return false;
  const current = parts[0];
  if (current === undefined || !segmentRegex(head).test(current)) return false;
  return matchParts(rest, parts.slice(1));
}

export function matchGlob(pattern: string, filePath: string): boolean {
  const normalizedPattern = pattern.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const normalizedPath = filePath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalizedPattern || !normalizedPath) return false;
  return matchParts(normalizedPattern.split("/"), normalizedPath.split("/"));
}

export function evaluatePath(policy: GuardrailPolicy, input: string): PathDecision {
  const normalized = normalizeRepoPath(input);
  if (!normalized) {
    return {
      path: input,
      decision: "deny",
      reason: "Path is empty, absolute, or escapes the repository.",
    };
  }
  for (const pattern of policy.paths.deny) {
    if (matchGlob(pattern, normalized)) {
      return {
        path: normalized,
        decision: "deny",
        reason: `Matches denylist pattern ${pattern}.`,
      };
    }
  }
  if (policy.paths.allow.length === 0) {
    return { path: normalized, decision: "allow", reason: "No allowlist is set." };
  }
  for (const pattern of policy.paths.allow) {
    if (matchGlob(pattern, normalized)) {
      return {
        path: normalized,
        decision: "allow",
        reason: `Matches allowlist pattern ${pattern}.`,
      };
    }
  }
  return {
    path: normalized,
    decision: "deny",
    reason: "Matches no allowlist pattern.",
  };
}

export function evaluateBudget(policy: GuardrailPolicy, usage: BudgetUsage): BudgetDecision {
  const breaches: BudgetDecision["breaches"] = [];
  if (usage.steps > policy.budgets.maxSteps) breaches.push("steps");
  if (usage.elapsedMs > policy.budgets.maxMinutes * 60_000) breaches.push("minutes");
  if (usage.tokens > policy.budgets.maxTokens) breaches.push("tokens");
  return { ok: breaches.length === 0, breaches };
}

export function requiresApproval(policy: GuardrailPolicy, action: GuardedAction): boolean {
  return policy.gates.requireHumanApproval.includes(action);
}

export function planChecks(policy: GuardrailPolicy): CheckPlan[] {
  return policy.checks.required.map((check) => ({
    name: check.name,
    command: check.command,
    status: "pending",
  }));
}

export interface AgentPlan {
  paths: string[];
  action: GuardedAction;
  steps: number;
  elapsedMs: number;
  tokens: number;
}

export interface PlanEvaluation {
  paths: PathDecision[];
  budget: BudgetDecision;
  checks: CheckPlan[];
  action: GuardedAction;
  approvalRequired: boolean;
  blocked: boolean;
}

export function evaluatePlan(policy: GuardrailPolicy, plan: AgentPlan): PlanEvaluation {
  const paths = plan.paths.map((filePath) => evaluatePath(policy, filePath));
  const budget = evaluateBudget(policy, plan);
  const checks = planChecks(policy);
  const approvalRequired = requiresApproval(policy, plan.action);
  const blocked = paths.some((item) => item.decision === "deny") || !budget.ok;
  return { paths, budget, checks, action: plan.action, approvalRequired, blocked };
}

export function summarizeEvaluation(evaluation: PlanEvaluation): string {
  const pathBits = evaluation.paths.map(
    (item) => `${item.path} ${item.decision === "allow" ? "allowed" : "denied"}`,
  );
  const budget = evaluation.budget.ok
    ? "Budgets within limits."
    : `Budget exceeded (${evaluation.budget.breaches.join(", ")}).`;
  const gate = evaluation.approvalRequired
    ? `${evaluation.action} requires human approval.`
    : `${evaluation.action} does not require approval.`;
  const checks =
    evaluation.checks.length === 0
      ? "No required checks."
      : `Required checks still pending: ${evaluation.checks.map((check) => check.name).join(", ")}.`;
  return `${pathBits.join(", ")}. ${budget} ${gate} ${checks}`;
}
