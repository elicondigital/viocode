import type { Project, ProjectGroup } from "./api";

export interface GroupedProjects {
  groups: Array<{ group: ProjectGroup; projects: Project[] }>;
  ungrouped: Project[];
}

export function collapsedGroupsKey(userId: string, organizationId: string): string {
  return `viocode.collapsedProjectGroups.${userId}.${organizationId}`;
}

export function readCollapsedGroupIds(userId: string, organizationId: string): string[] {
  try {
    const raw = localStorage.getItem(collapsedGroupsKey(userId, organizationId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function writeCollapsedGroupIds(userId: string, organizationId: string, ids: string[]): void {
  localStorage.setItem(collapsedGroupsKey(userId, organizationId), JSON.stringify(ids));
}

export function groupProjects(projects: Project[], groups: ProjectGroup[]): GroupedProjects {
  const known = new Set(groups.map((group) => group.id));
  const buckets = new Map(groups.map((group) => [group.id, [] as Project[]]));
  const ungrouped: Project[] = [];
  for (const project of projects) {
    if (project.groupId && known.has(project.groupId)) buckets.get(project.groupId)?.push(project);
    else ungrouped.push(project);
  }
  return {
    groups: groups.map((group) => ({ group, projects: buckets.get(group.id) ?? [] })),
    ungrouped,
  };
}

export function projectSearchHint(project: Project, groups: ProjectGroup[]): string {
  const group = project.groupId ? groups.find((item) => item.id === project.groupId) : undefined;
  return group ? `Project in ${group.name}` : "Project";
}
