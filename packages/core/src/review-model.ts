import type { CheckPlan, GuardrailPolicy } from "./guardrails.js";
import type { ReviewFile } from "./diff.js";
import type { ApprovalRequest, GitProviderId, GuardedAction, GuardrailEvent, RemoteCheckStatus, ReviewComment } from "./models.js";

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
  checks: RemoteCheckStatus[];
  approval: ApprovalRequest | null;
  canPush: boolean;
  workInProgress: boolean;
  reviewReady: boolean;
  canApprove: boolean;
  canManualPush: boolean;
  guardrails: {
    budgets: GuardrailPolicy["budgets"];
    gates: GuardedAction[];
    checks: CheckPlan[];
    events: GuardrailEvent[];
  };
}
