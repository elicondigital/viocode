import { useEffect, useState } from "react";
import { deleteBoardConfirmMessage } from "../board-actions";
import {
  api,
  type AgentProfile,
  type ConnectedRunnerInfo,
  type Project,
  type ProjectAgentRole,
  type ProjectGitIntegration,
  type ProjectJiraConfig,
  type WorkflowColumn,
} from "../api";

const ROLE_SUGGESTIONS = ["Coder", "DevOps", "Sysadmin", "Reviewer", "Architect"] as const;

export function BoardSettingsView({
  project,
  hosted = false,
  canDelete = false,
  onProject,
  onDeleted,
  onBack,
}: {
  project: Project | null;
  hosted?: boolean;
  canDelete?: boolean;
  onProject: (project: Project) => void;
  onDeleted?: (projectId: string) => void;
  onBack: () => void;
}) {
  const [repoPath, setRepoPath] = useState(project?.localPath ?? project?.repoRoot ?? "");
  const [runners, setRunners] = useState<ConnectedRunnerInfo[]>([]);
  const [runnerRepos, setRunnerRepos] = useState<string[]>([]);
  const [columns, setColumns] = useState<WorkflowColumn[]>([]);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [roles, setRoles] = useState<ProjectAgentRole[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [git, setGit] = useState({
    provider: "github" as ProjectGitIntegration["provider"],
    baseUrl: "",
    owner: "",
    repo: "",
    defaultBaseBranch: "main",
    username: "",
    token: "",
  });
  const [gitPreview, setGitPreview] = useState<string | null>(null);
  const [jira, setJira] = useState({
    enabled: false,
    baseUrl: "",
    authMode: "basic" as ProjectJiraConfig["authMode"],
    email: "",
    token: "",
    projectKey: "",
    jqlFilter: "",
    syncDirection: "bidirectional" as ProjectJiraConfig["syncDirection"],
    syncIntervalSeconds: 0,
    mappingBacklog: "To Do",
    mappingProgress: "In Progress",
    mappingReview: "In Review",
    mappingDone: "Done",
  });
  const [jiraPreview, setJiraPreview] = useState<string | null>(null);
  const [boardName, setBoardName] = useState(project?.name ?? "");

  async function load() {
    if (!project) return;
    const [nextGit, nextJira, nextRunners, nextColumns, nextAgents, nextRoles] = await Promise.all([
      api<ProjectGitIntegration | null>(`/api/projects/${project.id}/git`),
      api<ProjectJiraConfig | null>(`/api/projects/${project.id}/jira`),
      api<ConnectedRunnerInfo[]>("/api/runners"),
      api<WorkflowColumn[]>(`/api/projects/${project.id}/workflow`),
      api<AgentProfile[]>("/api/agent-profiles"),
      api<ProjectAgentRole[]>(`/api/projects/${project.id}/agent-roles`),
    ]);
    setRunners(nextRunners);
    setRunnerRepos(nextRunners[0]?.repos ?? []);
    setColumns(nextColumns);
    setAgents(nextAgents);
    setRoles(nextRoles);
    setRepoPath(project.localPath ?? project.repoRoot ?? "");
    setBoardName(project.name);
    if (nextGit) {
      setGit({
        provider: nextGit.provider,
        baseUrl: nextGit.baseUrl ?? "",
        owner: nextGit.owner,
        repo: nextGit.repo,
        defaultBaseBranch: nextGit.defaultBaseBranch,
        username: nextGit.username ?? "",
        token: "",
      });
      setGitPreview(nextGit.tokenPreview);
    }
    if (nextJira) {
      setJira({
        enabled: nextJira.enabled,
        baseUrl: nextJira.baseUrl,
        authMode: nextJira.authMode,
        email: nextJira.email ?? "",
        token: "",
        projectKey: nextJira.projectKey,
        jqlFilter: nextJira.jqlFilter ?? "",
        syncDirection: nextJira.syncDirection,
        syncIntervalSeconds: nextJira.syncIntervalSeconds,
        mappingBacklog: nextJira.statusMapping.backlog ?? "To Do",
        mappingProgress: nextJira.statusMapping.in_progress ?? "In Progress",
        mappingReview: nextJira.statusMapping.review ?? "In Review",
        mappingDone: nextJira.statusMapping.done ?? "Done",
      });
      setJiraPreview(nextJira.tokenPreview);
    }
  }

  useEffect(() => {
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load board settings"));
  }, [project?.id]);

  async function attachRepo() {
    if (!project) return;
    const picked = repoPath.trim();
    if (!picked) return;
    if (runners[0]) {
      const inspected = await api<{ ok: boolean; inspection?: { message?: string | null }; message?: string }>(
        "/api/runners/inspect-path",
        { method: "POST", body: JSON.stringify({ path: picked }) },
      );
      if (!inspected.ok) {
        throw new Error(inspected.inspection?.message ?? inspected.message ?? "The connected runner cannot use that folder.");
      }
    }
    const updated = await api<Project>(`/api/projects/${project.id}/attach-repo`, {
      method: "POST",
      body: JSON.stringify({ repoPath: picked }),
    });
    onProject(updated);
    setRepoPath(updated.localPath ?? updated.repoRoot ?? picked);
    setNotice("Saved your folder on this computer for this board.");
  }

  if (!project) {
    return (
      <section className="h-full overflow-auto">
        <header className="pagehead">
          <div className="crumbs">Board</div>
          <h1>Board settings</h1>
          <p className="mt-1 text-sm text-muted">Open a board to change its folder, workflow, integrations, and agent roles.</p>
        </header>
      </section>
    );
  }

  return (
    <section className="h-full overflow-auto">
      <header className="pagehead">
        <div className="crumbs">Board · {project.name}</div>
        <h1>Board settings for {project.name}</h1>
        <p className="mt-1 text-sm text-muted">These settings apply only to this board. Your folder stays personal.</p>
        <button type="button" className="mt-3 text-xs text-signal" onClick={onBack}>
          Back to board
        </button>
      </header>
      <div className="px-5 py-4">
        {error ? <p className="mt-2 text-sm text-deny">{error}</p> : null}
        {notice ? <p className="mt-2 text-sm text-ok">{notice}</p> : null}
        <div className="mt-6 max-w-2xl space-y-6">
          <section className="rounded border border-line bg-panel p-4">
            <h2 className="text-sm font-medium">Board name</h2>
            <p className="mt-1 text-xs text-muted">Rename this board. The new name shows in the sidebar, board, and search.</p>
            <form
              className="mt-3 flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const next = boardName.trim();
                if (!next) return;
                void api<Project>(`/api/projects/${project.id}`, {
                  method: "PATCH",
                  body: JSON.stringify({ name: next }),
                })
                  .then((updated) => {
                    setError(null);
                    setBoardName(updated.name);
                    onProject(updated);
                    setNotice("Board renamed.");
                  })
                  .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not rename the board"));
              }}
            >
              <input
                value={boardName}
                onChange={(event) => setBoardName(event.target.value)}
                className="min-w-0 flex-1 rounded border border-line bg-ink px-3 py-2 text-sm"
                aria-label="Board name"
              />
              <button type="submit" className="rounded border border-signal px-3 py-2 text-sm text-signal">
                Rename
              </button>
            </form>
          </section>

          <section className="rounded border border-line bg-panel p-4">
            <h2 className="text-sm font-medium">Your folder on this computer</h2>
            <p className="mt-1 text-xs text-muted">
              This is a folder on your own computer, not a path on the Viocode server. Each person on {project.name} sets their own checkout.
              Card work uses this folder. If it is missing, the room shows an error instead of running somewhere else.
            </p>
            {runners[0]?.needsUpgrade || runners[0]?.canSelfUpdate === false ? (
              <p className="mt-2 text-xs text-hold">
                This runner is too old to update itself. Copy the install command from Personal settings and rerun it on your computer.
              </p>
            ) : null}
            <div className="mt-3 flex gap-2">
              <input
                value={repoPath}
                onChange={(event) => setRepoPath(event.target.value)}
                className="min-w-0 flex-1 rounded border border-line bg-ink px-3 py-2 text-sm"
                aria-label="Your folder on this computer"
                placeholder="~/Projects/my-app"
              />
              <button
                type="button"
                onClick={() => void attachRepo().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save folder"))}
                className="rounded border border-signal px-3 py-2 text-sm text-signal"
              >
                Save folder
              </button>
            </div>
            {runnerRepos.length > 0 ? (
              <label className="mt-3 block text-xs text-muted">
                Repos the runner found in allowed folders
                <select
                  className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper"
                  value=""
                  onChange={(event) => {
                    if (event.target.value) setRepoPath(event.target.value);
                  }}
                >
                  <option value="">Pick a folder on this computer</option>
                  {runnerRepos.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {hosted ? <p className="mt-2 text-xs text-muted">Hosted mode uses the folder reported by your runner.</p> : null}
          </section>

          <section className="rounded border border-line bg-panel p-4">
            <h2 className="text-sm font-medium">Workflow</h2>
            <p className="mt-1 text-xs text-muted">Columns on {project.name}. The board Workflow button still opens the same editor.</p>
            <WorkflowEditor
              columns={columns}
              onSave={async (next) => {
                const saved = await api<WorkflowColumn[]>(`/api/projects/${project.id}/workflow`, {
                  method: "PUT",
                  body: JSON.stringify({ columns: next }),
                });
                setColumns(saved);
                setNotice("Workflow saved.");
              }}
            />
          </section>

          <section className="rounded border border-line bg-panel p-4">
            <h2 className="text-sm font-medium">GitHub and Bitbucket</h2>
            <p className="mt-1 text-xs text-muted">Project token is encrypted at rest. Agent env vars such as GITHUB_TOKEN override it for that agent.</p>
            <div className="mt-3 grid gap-2">
              <label className="text-xs text-muted">
                Provider
                <select
                  value={git.provider}
                  onChange={(event) => setGit((current) => ({ ...current, provider: event.target.value as ProjectGitIntegration["provider"] }))}
                  className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper"
                >
                  <option value="github">GitHub</option>
                  <option value="bitbucket-cloud">Bitbucket Cloud</option>
                  <option value="bitbucket-server">Bitbucket Server</option>
                </select>
              </label>
              <label className="text-xs text-muted">
                Base URL
                <input value={git.baseUrl} onChange={(event) => setGit((current) => ({ ...current, baseUrl: event.target.value }))} placeholder="GitHub Enterprise or Bitbucket Server" className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                Owner, workspace, or project key
                <input value={git.owner} onChange={(event) => setGit((current) => ({ ...current, owner: event.target.value }))} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                Repository slug
                <input value={git.repo} onChange={(event) => setGit((current) => ({ ...current, repo: event.target.value }))} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                Default base branch
                <input value={git.defaultBaseBranch} onChange={(event) => setGit((current) => ({ ...current, defaultBaseBranch: event.target.value }))} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                Bitbucket username
                <input value={git.username} onChange={(event) => setGit((current) => ({ ...current, username: event.target.value }))} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                Project token
                <input type="password" value={git.token} onChange={(event) => setGit((current) => ({ ...current, token: event.target.value }))} placeholder={gitPreview ? `Saved token ${gitPreview}` : "Paste a token"} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <button
                type="button"
                onClick={() => {
                  void api<ProjectGitIntegration>(`/api/projects/${project.id}/git`, {
                    method: "PUT",
                    body: JSON.stringify({
                      provider: git.provider,
                      baseUrl: git.baseUrl || null,
                      owner: git.owner,
                      repo: git.repo,
                      defaultBaseBranch: git.defaultBaseBranch,
                      username: git.username || null,
                      token: git.token || undefined,
                    }),
                  })
                    .then((saved) => {
                      setError(null);
                      setGitPreview(saved.tokenPreview);
                      setGit((current) => ({ ...current, token: "" }));
                      setNotice("Git integration saved.");
                      onProject({ ...project, gitProvider: saved.provider });
                    })
                    .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save Git settings"));
                }}
                className="rounded bg-signal px-3 py-2 text-sm font-medium text-ink"
              >
                Save Git integration
              </button>
            </div>
          </section>

          <section className="rounded border border-line bg-panel p-4">
            <h2 className="text-sm font-medium">Jira sync</h2>
            <p className="mt-1 text-xs text-muted">Optional two-way Kanban sync for {project.name}. The Viocode board stays usable with Jira off.</p>
            <label className="mt-3 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={jira.enabled} onChange={(event) => setJira((current) => ({ ...current, enabled: event.target.checked }))} />
              Enable Jira for this project
            </label>
            <div className="mt-3 grid gap-2">
              <label className="text-xs text-muted">
                Base URL
                <input value={jira.baseUrl} onChange={(event) => setJira((current) => ({ ...current, baseUrl: event.target.value }))} placeholder="https://your-domain.atlassian.net" className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                Auth mode
                <select value={jira.authMode} onChange={(event) => setJira((current) => ({ ...current, authMode: event.target.value as ProjectJiraConfig["authMode"] }))} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper">
                  <option value="basic">Basic (email or username + token)</option>
                  <option value="bearer">Bearer PAT</option>
                </select>
              </label>
              <label className="text-xs text-muted">
                Email or username
                <input value={jira.email} onChange={(event) => setJira((current) => ({ ...current, email: event.target.value }))} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                API token or PAT
                <input type="password" value={jira.token} onChange={(event) => setJira((current) => ({ ...current, token: event.target.value }))} placeholder={jiraPreview ? `Saved token ${jiraPreview}` : "Paste a token"} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                Project key
                <input value={jira.projectKey} onChange={(event) => setJira((current) => ({ ...current, projectKey: event.target.value }))} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                JQL filter
                <input value={jira.jqlFilter} onChange={(event) => setJira((current) => ({ ...current, jqlFilter: event.target.value }))} placeholder="Optional" className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                Sync direction
                <select value={jira.syncDirection} onChange={(event) => setJira((current) => ({ ...current, syncDirection: event.target.value as ProjectJiraConfig["syncDirection"] }))} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper">
                  <option value="pull">Pull</option>
                  <option value="push">Push</option>
                  <option value="bidirectional">Bidirectional</option>
                </select>
              </label>
              <label className="text-xs text-muted">
                Backlog maps to
                <input value={jira.mappingBacklog} onChange={(event) => setJira((current) => ({ ...current, mappingBacklog: event.target.value }))} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                In Progress maps to
                <input value={jira.mappingProgress} onChange={(event) => setJira((current) => ({ ...current, mappingProgress: event.target.value }))} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                Review maps to
                <input value={jira.mappingReview} onChange={(event) => setJira((current) => ({ ...current, mappingReview: event.target.value }))} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                Done maps to
                <input value={jira.mappingDone} onChange={(event) => setJira((current) => ({ ...current, mappingDone: event.target.value }))} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
              </label>
              <label className="text-xs text-muted">
                Background sync interval (seconds, 0 disables)
                <input
                  type="number"
                  min={0}
                  value={jira.syncIntervalSeconds}
                  onChange={(event) => setJira((current) => ({ ...current, syncIntervalSeconds: Number(event.target.value) }))}
                  className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper"
                />
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void api<ProjectJiraConfig>(`/api/projects/${project.id}/jira`, {
                      method: "PUT",
                      body: JSON.stringify({
                        enabled: jira.enabled,
                        baseUrl: jira.baseUrl,
                        authMode: jira.authMode,
                        email: jira.email || null,
                        token: jira.token || undefined,
                        projectKey: jira.projectKey,
                        jqlFilter: jira.jqlFilter || null,
                        syncDirection: jira.syncDirection,
                        syncIntervalSeconds: jira.syncIntervalSeconds,
                        statusMapping: {
                          backlog: jira.mappingBacklog,
                          in_progress: jira.mappingProgress,
                          review: jira.mappingReview,
                          done: jira.mappingDone,
                        },
                      }),
                    })
                      .then((saved) => {
                        setError(null);
                        setJiraPreview(saved.tokenPreview);
                        setJira((current) => ({ ...current, token: "" }));
                        setNotice("Jira settings saved.");
                        onProject({ ...project, issueTracker: saved.enabled ? "jira" : project.issueTracker });
                      })
                      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save Jira settings"));
                  }}
                  className="rounded bg-signal px-3 py-2 text-sm font-medium text-ink"
                >
                  Save Jira
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void api(`/api/projects/${project.id}/sync`, { method: "POST" })
                      .then(() => setNotice("Jira sync finished."))
                      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not sync Jira"));
                  }}
                  className="rounded border border-signal px-3 py-2 text-sm text-signal"
                >
                  Sync Now
                </button>
              </div>
            </div>
          </section>

          <section className="rounded border border-line bg-panel p-4">
            <h2 className="text-sm font-medium">Agent roles</h2>
            <p className="mt-1 text-xs text-muted">Roles on {project.name}. Agents themselves are managed in Organization settings.</p>
            <div className="mt-3 space-y-3">
              {agents.map((agent) => {
                const role = roles.find((item) => item.agentId === agent.id);
                return (
                  <AgentRoleRow
                    key={agent.id}
                    agent={agent}
                    role={role ?? null}
                    onSave={async (roleName, responsibilities) => {
                      if (!roleName) {
                        if (role) await api(`/api/projects/${project.id}/agent-roles/${agent.id}`, { method: "DELETE" });
                      } else {
                        await api(`/api/projects/${project.id}/agent-roles/${agent.id}`, {
                          method: "PUT",
                          body: JSON.stringify({ role: roleName, responsibilities }),
                        });
                      }
                      setRoles(await api<ProjectAgentRole[]>(`/api/projects/${project.id}/agent-roles`));
                      setNotice("Agent role saved.");
                    }}
                    onError={setError}
                  />
                );
              })}
              {agents.length === 0 ? <p className="text-sm text-muted">No agents in this workspace yet.</p> : null}
            </div>
          </section>

          {canDelete ? (
            <section className="rounded border border-line bg-panel p-4">
              <h2 className="text-sm font-medium">Delete board</h2>
              <p className="mt-1 text-xs text-muted">
                Deleting {project.name} removes its cards, rooms, messages, workflow, Git and Jira settings, agent roles, approvals, and each person's saved folder.
                Active agent runs on this board are cancelled. The code repository, worktrees, branches, and remote GitHub, Bitbucket, or Jira issues are not changed.
              </p>
              <button
                type="button"
                className="mt-3 rounded border border-deny px-3 py-2 text-sm text-deny"
                onClick={() => {
                  if (!window.confirm(deleteBoardConfirmMessage(project.name))) return;
                  void Promise.resolve(onDeleted ? onDeleted(project.id) : api(`/api/projects/${project.id}`, { method: "DELETE" })).catch(
                    (reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not delete the board"),
                  );
                }}
              >
                Delete board
              </button>
            </section>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function AgentRoleRow({
  agent,
  role,
  onSave,
  onError,
}: {
  agent: AgentProfile;
  role: ProjectAgentRole | null;
  onSave: (roleName: string, responsibilities: string) => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const [roleName, setRoleName] = useState(role?.role ?? "");
  const [responsibilities, setResponsibilities] = useState(role?.responsibilities ?? "");
  useEffect(() => {
    setRoleName(role?.role ?? "");
    setResponsibilities(role?.responsibilities ?? "");
  }, [role]);
  return (
    <div className="rounded border border-line p-3">
      <div className="text-sm">@{agent.handle}</div>
      <div className="mt-2 flex flex-wrap gap-2">
        <select value={roleName} onChange={(event) => setRoleName(event.target.value)} className="rounded border border-line bg-ink px-2 py-1.5 text-sm">
          <option value="">No role</option>
          {ROLE_SUGGESTIONS.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
        <input
          value={responsibilities}
          onChange={(event) => setResponsibilities(event.target.value)}
          placeholder="Responsibilities"
          className="min-w-0 flex-1 rounded border border-line bg-ink px-2 py-1.5 text-sm"
        />
        <button
          type="button"
          className="rounded border border-signal px-2 py-1 text-sm text-signal"
          onClick={() => void onSave(roleName, responsibilities).catch((reason: unknown) => onError(reason instanceof Error ? reason.message : "Could not save the role"))}
        >
          Save role
        </button>
      </div>
    </div>
  );
}

function WorkflowEditor({
  columns,
  onSave,
}: {
  columns: WorkflowColumn[];
  onSave: (columns: Array<{ id?: string; key: string; label: string; color?: string | null }>) => Promise<void>;
}) {
  const [draft, setDraft] = useState(columns);
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(columns);
  }, [columns]);

  function move(index: number, delta: number) {
    const next = [...draft];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(target, 0, item);
    setDraft(next);
  }

  return (
    <div className="mt-3">
      <ul className="grid gap-2">
        {draft.map((column, index) => (
          <li key={column.id} className="flex flex-wrap items-center gap-2">
            <input
              value={column.label}
              onChange={(event) => setDraft((rows) => rows.map((row) => (row.id === column.id ? { ...row, label: event.target.value } : row)))}
              className="rounded border border-line bg-ink px-2 py-1.5 text-sm"
              aria-label={`${column.key} label`}
            />
            <span className="font-mono text-xs text-muted">{column.key}</span>
            <button type="button" onClick={() => move(index, -1)} className="text-xs text-muted">
              Left
            </button>
            <button type="button" onClick={() => move(index, 1)} className="text-xs text-muted">
              Right
            </button>
            <button type="button" onClick={() => setDraft((rows) => rows.filter((row) => row.id !== column.id))} className="text-xs text-deny" disabled={draft.length <= 1}>
              Delete
            </button>
          </li>
        ))}
      </ul>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const nextLabel = label.trim();
          if (!nextLabel) return;
          const key = nextLabel
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_+|_+$/g, "")
            .replace(/^[^a-z]+/, "col_");
          setDraft((rows) => [...rows, { id: `new_${key}`, projectId: rows[0]?.projectId ?? "", key: key || "column", label: nextLabel, position: rows.length, color: null, createdAt: "" }]);
          setLabel("");
        }}
      >
        <input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="New status" className="rounded border border-line bg-ink px-2 py-1.5 text-sm" />
        <button type="submit" className="rounded border border-line px-2 py-1 text-sm">
          Add status
        </button>
      </form>
      <button
        type="button"
        className="mt-3 rounded bg-signal px-3 py-2 text-sm font-medium text-ink"
        onClick={() =>
          void onSave(draft.map((column) => ({ id: column.id.startsWith("new_") ? undefined : column.id, key: column.key, label: column.label, color: column.color }))).catch(
            (reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save workflow"),
          )
        }
      >
        Save workflow
      </button>
      {error ? <p className="mt-2 text-sm text-deny">{error}</p> : null}
    </div>
  );
}
