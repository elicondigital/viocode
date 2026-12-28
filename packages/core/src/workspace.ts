import { slugify } from "./ids.js";

export interface WorktreePlan {
  branchName: string;
  worktreePath: string;
}

export function planWorktree(cardId: string, title: string): WorktreePlan {
  const suffix = cardId.slice(-6);
  return {
    branchName: `viocode/${slugify(title, 40)}-${suffix}`,
    worktreePath: `.viocode/worktrees/${cardId}`,
  };
}
