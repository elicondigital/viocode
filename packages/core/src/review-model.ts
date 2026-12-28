import type { CheckPlan, GuardrailPolicy } from "./guardrails.js";
import type { ReviewFile } from "./diff.js";
import type { GitProviderId, GuardedAction, GuardrailEvent, ReviewComment } from "./models.js";

export interface ReviewPullRequest {
  number: number;
  title: string;
  url: string;
  state: "open" | "closed" | "merged";
}

export interface ReviewPayload {
  source: "preview" | "worktree" | GitProviderId;
  note: string;
  pullRequest: ReviewPullRequest | null;
  files: ReviewFile[];
  comments: ReviewComment[];
  guardrails: {
    budgets: GuardrailPolicy["budgets"];
    gates: GuardedAction[];
    checks: CheckPlan[];
    events: GuardrailEvent[];
  };
}
