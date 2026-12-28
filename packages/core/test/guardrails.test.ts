import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  evaluateBudget,
  evaluatePath,
  evaluatePlan,
  parseGuardrails,
  planChecks,
  requiresApproval,
  summarizeEvaluation,
} from "../src/guardrails.js";

const policy = parseGuardrails(readFileSync(path.resolve("guardrails.example.yaml"), "utf8"));

describe("guardrail policy", () => {
  it("parses the example file", () => {
    expect(policy.version).toBe(1);
    expect(policy.budgets.maxSteps).toBe(40);
    expect(planChecks(policy).map((check) => check.name)).toEqual(["typecheck", "test"]);
  });

  it("rejects a policy with the wrong version", () => {
    expect(() => parseGuardrails("version: 2\npaths:\n  allow: []\n  deny: []\nbudgets:\n  maxSteps: 1\n  maxMinutes: 1\n  maxTokens: 1\n")).toThrow();
  });
});

describe("evaluatePath", () => {
  it("allows a path inside an allowlist and denies everything else", () => {
    expect(evaluatePath(policy, "packages/core/src/guardrails.ts").decision).toBe("allow");
    expect(evaluatePath(policy, "README.md").decision).toBe("deny");
  });

  it("lets a denylist win over an allowlist", () => {
    const decision = evaluatePath(policy, "secrets/token.pem");
    expect(decision.decision).toBe("deny");
    expect(decision.reason).toContain("denylist");
  });

  it("denies dotenv files and pem keys", () => {
    expect(evaluatePath(policy, ".env").decision).toBe("deny");
    expect(evaluatePath(policy, ".env.local").decision).toBe("deny");
    expect(evaluatePath(policy, "keys/prod.pem").decision).toBe("deny");
  });

  it("denies absolute paths and traversal", () => {
    expect(evaluatePath(policy, "/etc/passwd").decision).toBe("deny");
    expect(evaluatePath(policy, "../outside.ts").decision).toBe("deny");
    expect(evaluatePath(policy, "src/../../outside.ts").decision).toBe("deny");
  });

  it("allows any relative path when the allowlist is empty, except denials", () => {
    const open = parseGuardrails(`
version: 1
paths:
  allow: []
  deny:
    - ".env"
budgets:
  maxSteps: 5
  maxMinutes: 5
  maxTokens: 50
`);
    expect(evaluatePath(open, "README.md").decision).toBe("allow");
    expect(evaluatePath(open, ".env").decision).toBe("deny");
  });

  it("matches nested globstars", () => {
    expect(evaluatePath(policy, "docs/guide/setup.md").decision).toBe("allow");
    expect(evaluatePath(policy, "apps/web/src/App.tsx").decision).toBe("allow");
  });
});

describe("evaluateBudget", () => {
  it("accepts usage on the limit and rejects each breached dimension", () => {
    expect(evaluateBudget(policy, { steps: 40, elapsedMs: 30 * 60_000, tokens: 200_000 }).ok).toBe(true);
    expect(evaluateBudget(policy, { steps: 41, elapsedMs: 0, tokens: 0 }).breaches).toEqual(["steps"]);
    expect(evaluateBudget(policy, { steps: 0, elapsedMs: 30 * 60_000 + 1, tokens: 0 }).breaches).toEqual(["minutes"]);
    expect(evaluateBudget(policy, { steps: 0, elapsedMs: 0, tokens: 200_001 }).breaches).toEqual(["tokens"]);
  });
});

describe("approval gates", () => {
  it("holds push and pull request creation", () => {
    expect(requiresApproval(policy, "push")).toBe(true);
    expect(requiresApproval(policy, "open_pull_request")).toBe(true);
    expect(requiresApproval(policy, "commit")).toBe(false);
  });

  it("summarizes a mixed plan", () => {
    const evaluation = evaluatePlan(policy, {
      paths: ["src/app.ts", ".env"],
      action: "open_pull_request",
      steps: 4,
      elapsedMs: 1000,
      tokens: 180,
    });
    expect(evaluation.blocked).toBe(true);
    expect(evaluation.approvalRequired).toBe(true);
    const summary = summarizeEvaluation(evaluation);
    expect(summary.startsWith("src/app.ts allowed")).toBe(true);
    expect(summary).toContain("src/app.ts allowed");
    expect(summary).toContain(".env denied");
    expect(summary).toContain("requires human approval");
  });
});
