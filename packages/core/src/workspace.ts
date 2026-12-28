export interface WorktreePlan {
  branchName: string;
  worktreePath: string;
}

export function planWorktree(cardId: string, title: string): WorktreePlan {
  void title;
  return {
    branchName: `viocode/card-${cardId}`,
    worktreePath: `.viocode/worktrees/${cardId}`,
  };
}
