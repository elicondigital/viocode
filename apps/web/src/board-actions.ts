export function deleteBoardConfirmMessage(name: string): string {
  return `Delete board "${name}"? This removes its cards, rooms, messages, workflow, Git and Jira settings, agent roles, approvals, and each person's saved folder. Active agent runs on this board are cancelled. The code repository, worktrees, branches, and remote GitHub, Bitbucket, or Jira issues are not changed.`;
}
