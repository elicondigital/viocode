import { useEffect, useState } from "react";
import { api, type AppSettings, type ConnectedRunnerInfo, type DetectedCli, type Project, type ProjectGitIntegration, type ProjectJiraConfig, type ProviderConfig } from "../api";

const PROVIDERS: Array<{ kind: ProviderConfig["kind"]; label: string; secret: boolean }> = [
  { kind: "cli-claude", label: "Claude Code CLI", secret: false },
  { kind: "cli-codex", label: "Codex CLI", secret: false },
  { kind: "cli-opencode", label: "OpenCode CLI", secret: false },
  { kind: "api-anthropic", label: "Anthropic API", secret: true },
  { kind: "api-openai", label: "OpenAI API", secret: true },
  { kind: "api-openrouter", label: "OpenRouter / OpenAI compatible", secret: true },
];

export function SettingsView({ project, onProject }: { project: Project; onProject: (project: Project) => void }) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [detected, setDetected] = useState<DetectedCli[]>([]);
  const [runners, setRunners] = useState<ConnectedRunnerInfo[]>([]);
  const [runnerToken, setRunnerToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [controlPlaneUrl, setControlPlaneUrl] = useState(localStorage.getItem("viocode.controlPlaneUrl") ?? "http://127.0.0.1:8787");
  const [repoPath, setRepoPath] = useState(project.repoRoot ?? "");
  const [secrets, setSecrets] = useState<Record<string, string>>({});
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

  async function load() {
    const storedToken = sessionStorage.getItem("viocode.runnerToken");
    const [nextSettings, nextProviders, nextDetected, nextGit, nextJira, nextRunners, tokenResponse] = await Promise.all([
      api<AppSettings>("/api/settings"),
      api<ProviderConfig[]>("/api/providers"),
      api<DetectedCli[]>("/api/providers/detect"),
      api<ProjectGitIntegration | null>(`/api/projects/${project.id}/git`),
      api<ProjectJiraConfig | null>(`/api/projects/${project.id}/jira`),
      api<ConnectedRunnerInfo[]>("/api/runners"),
      storedToken
        ? Promise.resolve({ token: storedToken })
        : api<{ token: string }>("/api/auth/tokens", { method: "POST", body: JSON.stringify({}) }),
    ]);
    setSettings(nextSettings);
    setProviders(nextProviders);
    setDetected(nextDetected);
    setRunners(nextRunners);
    sessionStorage.setItem("viocode.runnerToken", tokenResponse.token);
    setRunnerToken(tokenResponse.token);
    if (nextSettings.controlPlaneUrl) setControlPlaneUrl(nextSettings.controlPlaneUrl);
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
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load settings"));
  }, [project.id]);

  async function saveControlPlane() {
    localStorage.setItem("viocode.controlPlaneUrl", controlPlaneUrl);
    const saved = await api<AppSettings>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ controlPlaneUrl }),
    });
    setSettings(saved);
    setNotice("Control plane URL saved.");
  }

  const runnerServer = controlPlaneUrl.replace(/\/$/, "") || "http://127.0.0.1:8787";
  const runnerCommand = [
    "npm run runner -- connect",
    `--server ${runnerServer}`,
    runnerToken ? `--token ${runnerToken}` : null,
    repoPath ? `--repo ${repoPath}` : null,
  ]
    .filter(Boolean)
    .join(" ");

  async function copyRunnerCommand() {
    await navigator.clipboard.writeText(runnerCommand);
    setCopied(true);
    setNotice("Runner connect command copied.");
  }

  async function refreshRunners() {
    const [nextRunners, nextDetected] = await Promise.all([
      api<ConnectedRunnerInfo[]>("/api/runners"),
      api<DetectedCli[]>("/api/providers/detect"),
    ]);
    setRunners(nextRunners);
    setDetected(nextDetected);
  }

  async function saveProvider(kind: ProviderConfig["kind"]) {
    const current = providers.find((item) => item.kind === kind);
    const saved = await api<ProviderConfig>("/api/providers", {
      method: "PUT",
      body: JSON.stringify({
        kind,
        enabled: current?.enabled ?? true,
        secret: secrets[kind] || undefined,
        baseUrl: current?.baseUrl ?? null,
        model: current?.model ?? null,
      }),
    });
    setProviders((rows) => [...rows.filter((row) => row.kind !== kind), saved]);
    setSecrets((currentSecrets) => ({ ...currentSecrets, [kind]: "" }));
    setNotice(`${saved.label} saved.`);
  }

  async function attachRepo() {
    const picked = repoPath.trim();
    if (!picked) return;
    const updated = await api<Project>(`/api/projects/${project.id}/attach-repo`, {
      method: "POST",
      body: JSON.stringify({ repoPath: picked }),
    });
    onProject(updated);
    setNotice("Local git repository attached.");
  }

  return (
    <section className="h-full overflow-auto px-5 py-4">
      <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">Settings</div>
      <h1 className="text-xl font-semibold tracking-tight">Providers and local runtime</h1>
      {settings?.secretWarning ? <p className="mt-2 text-sm text-hold">{settings.secretWarning}</p> : null}
      {error ? <p className="mt-2 text-sm text-deny">{error}</p> : null}
      {notice ? <p className="mt-2 text-sm text-ok">{notice}</p> : null}

      <div className="mt-6 max-w-2xl space-y-6">
        <section className="rounded border border-line bg-panel p-4">
          <h2 className="text-sm font-medium">Control plane URL</h2>
          <p className="mt-1 text-xs text-muted">Point this browser at localhost or a self-hosted Viocode server. The UI is a web app, including on mobile.</p>
          <div className="mt-3 flex gap-2">
            <input
              value={controlPlaneUrl}
              onChange={(event) => setControlPlaneUrl(event.target.value)}
              className="min-w-0 flex-1 rounded border border-line bg-ink px-3 py-2 text-sm"
              aria-label="Control plane URL"
            />
            <button type="button" onClick={() => void saveControlPlane().catch((reason: unknown) => setError(String(reason)))} className="rounded bg-signal px-3 py-2 text-sm font-medium text-ink">
              Save
            </button>
          </div>
        </section>

        <section className="rounded border border-line bg-panel p-4">
          <h2 className="text-sm font-medium">Local git repository</h2>
          <p className="mt-1 text-xs text-muted">Type a local git checkout path. Each card gets an isolated worktree under this repository, either on the control plane host or on a connected runner.</p>
          <div className="mt-3 flex gap-2">
            <input
              value={repoPath}
              onChange={(event) => setRepoPath(event.target.value)}
              className="min-w-0 flex-1 rounded border border-line bg-ink px-3 py-2 text-sm"
              aria-label="Repository path"
            />
            <button type="button" onClick={() => void attachRepo().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not attach repo"))} className="rounded border border-signal px-3 py-2 text-sm text-signal">
              Attach repo
            </button>
          </div>
        </section>

        <section className="rounded border border-line bg-panel p-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-medium">Local Runners</h2>
            <button type="button" onClick={() => void refreshRunners().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not refresh runners"))} className="text-xs text-signal">
              Refresh
            </button>
          </div>
          <p className="mt-1 text-xs text-muted">
            Start `viocode-runner` on the machine that has your Claude Code, Codex, or OpenCode subscription. The runner opens an outbound WebSocket, so you do not need port forwarding. Subscription tokens stay on that machine.
          </p>
          {runners.length === 0 ? (
            <p className="mt-3 text-sm text-muted">No runner is connected. Local `npm run dev` still executes CLIs in process when they are on PATH.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {runners.map((runner) => (
                <li key={runner.id} className="rounded border border-line px-3 py-2 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span>
                      {runner.name} <span className="font-mono text-xs text-muted">{runner.hostname}</span>
                    </span>
                    <span className="text-ok">{runner.status}</span>
                  </div>
                  <div className="mt-1 font-mono text-xs text-muted">
                    CLIs: {(["claude", "codex", "opencode", "git"] as const).filter((name) => runner.clis[name]).join(", ") || "none"}
                  </div>
                  <div className="mt-1 font-mono text-xs text-muted">
                    Repos: {runner.repos.length > 0 ? runner.repos.join(", ") : "none attached"}
                  </div>
                  <div className="mt-1 font-mono text-xs text-muted">Last seen {new Date(runner.lastSeen).toLocaleString()}</div>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 rounded border border-line bg-ink p-3">
            <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">Connect command</div>
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs text-paper">{runnerCommand}</pre>
            <button type="button" onClick={() => void copyRunnerCommand().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not copy command"))} className="mt-2 rounded border border-signal px-3 py-2 text-sm text-signal">
              {copied ? "Copied" : "Copy command"}
            </button>
          </div>
        </section>

        <section className="rounded border border-line bg-panel p-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-medium">Local CLI subscriptions</h2>
            <button
              type="button"
              onClick={() =>
                void api<DetectedCli[]>("/api/providers/detect")
                  .then((rows) => {
                    setDetected(rows);
                    setNotice("Local CLI detection finished.");
                  })
                  .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not detect CLIs"))
              }
              className="text-xs text-signal"
            >
              Detect local CLIs
            </button>
          </div>
          <ul className="mt-3 space-y-2">
            {detected.map((cli) => (
              <li key={cli.id} className="flex items-center justify-between rounded border border-line px-3 py-2 text-sm">
                <span>
                  {cli.label} <span className="font-mono text-xs text-muted">{cli.command}</span>
                </span>
                <span className={cli.available ? "text-ok" : "text-muted"}>{cli.available ? "Installed" : "Not on PATH"}</span>
              </li>
            ))}
          </ul>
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
              onClick={() =>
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
                  .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save Git settings"))
              }
              className="rounded bg-signal px-3 py-2 text-sm font-medium text-ink"
            >
              Save Git integration
            </button>
          </div>
        </section>

        <section className="rounded border border-line bg-panel p-4">
          <h2 className="text-sm font-medium">Jira sync</h2>
          <p className="mt-1 text-xs text-muted">Optional two-way Kanban sync. The Viocode board stays usable with Jira off.</p>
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
                onClick={() =>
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
                    .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save Jira settings"))
                }
                className="rounded bg-signal px-3 py-2 text-sm font-medium text-ink"
              >
                Save Jira
              </button>
              <button
                type="button"
                onClick={() =>
                  void api(`/api/projects/${project.id}/sync`, { method: "POST" })
                    .then(() => setNotice("Jira sync finished."))
                    .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not sync Jira"))
                }
                className="rounded border border-signal px-3 py-2 text-sm text-signal"
              >
                Sync Now
              </button>
            </div>
          </div>
        </section>

        <section className="rounded border border-line bg-panel p-4">
          <h2 className="text-sm font-medium">API keys</h2>
          <p className="mt-1 text-xs text-muted">Keys are encrypted at rest. The UI only shows a masked preview.</p>
          <div className="mt-3 space-y-3">
            {PROVIDERS.filter((item) => item.secret).map((item) => {
              const current = providers.find((row) => row.kind === item.kind);
              return (
                <div key={item.kind} className="rounded border border-line p-3">
                  <div className="flex items-center justify-between text-sm">
                    <span>{item.label}</span>
                    <span className="font-mono text-xs text-muted">{current?.secretPreview ?? "No key"}</span>
                  </div>
                  <div className="mt-2 flex gap-2">
                    <input
                      type="password"
                      value={secrets[item.kind] ?? ""}
                      onChange={(event) => setSecrets((currentSecrets) => ({ ...currentSecrets, [item.kind]: event.target.value }))}
                      placeholder="Paste API key"
                      className="min-w-0 flex-1 rounded border border-line bg-ink px-3 py-2 text-sm"
                    />
                    <button type="button" onClick={() => void saveProvider(item.kind).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save key"))} className="rounded bg-signal px-3 py-2 text-sm font-medium text-ink">
                      Save
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </section>
  );
}
