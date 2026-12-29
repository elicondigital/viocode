import { describe, expect, it } from "vitest";
import { groupProjects, projectSearchHint } from "../src/project-groups";
import type { Project, ProjectGroup } from "../src/api";

function project(id: string, name: string, groupId: string | null): Project {
  return {
    id,
    organizationId: "org_1",
    name,
    slug: id,
    description: "",
    repoRoot: null,
    gitProvider: null,
    gitRemote: null,
    issueTracker: "native",
    groupId,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function group(id: string, name: string, position: number): ProjectGroup {
  return {
    id,
    organizationId: "org_1",
    name,
    position,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("project groups", () => {
  it("keeps a flat ungrouped list when no groups exist", () => {
    const projects = [project("prj_a", "Alpha", null), project("prj_b", "Beta", null)];
    expect(groupProjects(projects, [])).toEqual({ groups: [], ungrouped: projects });
  });

  it("places each project in at most one group and leaves the rest ungrouped", () => {
    const groups = [group("pgr_work", "Work", 0), group("pgr_home", "Home", 1)];
    const projects = [
      project("prj_a", "Alpha", "pgr_work"),
      project("prj_b", "Beta", null),
      project("prj_c", "Gamma", "pgr_home"),
      project("prj_d", "Delta", "pgr_missing"),
    ];
    const grouped = groupProjects(projects, groups);
    expect(grouped.groups[0]?.projects.map((item) => item.id)).toEqual(["prj_a"]);
    expect(grouped.groups[1]?.projects.map((item) => item.id)).toEqual(["prj_c"]);
    expect(grouped.ungrouped.map((item) => item.id)).toEqual(["prj_b", "prj_d"]);
  });

  it("includes the group name in search hints", () => {
    const groups = [group("pgr_work", "Work", 0)];
    expect(projectSearchHint(project("prj_a", "Alpha", "pgr_work"), groups)).toBe("Project in Work");
    expect(projectSearchHint(project("prj_b", "Beta", null), groups)).toBe("Project");
  });
});
