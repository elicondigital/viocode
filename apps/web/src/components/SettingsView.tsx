import { useEffect, useState } from "react";
import { api, type AppSettings, type ConnectedRunnerInfo, type DetectedCli, type Organization, type OrganizationMember, type Project, type ProjectGitIntegration, type ProjectJiraConfig, type ProviderConfig } from "../api";
import { isLoopbackAlias, pageControlPlaneUrl, runnerConnectServer } from "../control-plane";

const PROVIDERS: Array<{ kind: ProviderConfig["kind"]; label: string; secret: boolean }> = [
  { kind: "cli-claude", label: "Claude Code CLI", secret: false },
  { kind: "cli-codex", label: "Codex CLI", secret: false },
  { kind: "cli-opencode", label: "OpenCode CLI", secret: false },
  { kind: "api-anthropic", label: "Anthropic API", secret: true },
  { kind: "api-openai", label: "OpenAI API", secret: true },
  { kind: "api-openrouter", label: "OpenRouter / OpenAI compatible", secret: true },
];

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function SettingsView({
  project,
  hosted = false,
  publicUrl = null,
  onProject,
  onOrganizationsChanged,
}: {
  project: Project | null;
  hosted?: boolean;
  publicUrl?: string | null;
  onProject: (project: Project) => void;
  onOrganizationsChanged: () => void;
}) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [detected, setDetected] = useState<DetectedCli[]>([]);
  const [runners, setRunners] = useState<ConnectedRunnerInfo[]>([]);
  const [runnerToken, setRunnerToken] = useState<string | null>(null);
  const [copied, setCopied] = useState<"install" | "uninstall" | "foreground" | null>(null);
  const [controlPlaneUrl, setControlPlaneUrl] = useState(
    localStorage.getItem("viocode.controlPlaneUrl") ?? pageControlPlaneUrl(),
  );
  const [repoPath, setRepoPath] = useState(project?.localPath ?? project?.repoRoot ?? "");
  const [allowFolder, setAllowFolder] = useState("~/Projects");
  const [runnerRepos, setRunnerRepos] = useState<string[]>([]);
  const [allowedFolders, setAllowedFolders] = useState<string[]>([]);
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
      project ? api<ProjectGitIntegration | null>(`/api/projects/${project.id}/git`) : Promise.resolve(null),
      project ? api<ProjectJiraConfig | null>(`/api/projects/${project.id}/jira`) : Promise.resolve(null),
      api<ConnectedRunnerInfo[]>("/api/runners"),
      storedToken
        ? Promise.resolve({ token: storedToken })
        : api<{ token: string }>("/api/auth/tokens", { method: "POST", body: JSON.stringify({}) }),
    ]);
    setSettings(nextSettings);
    setProviders(nextProviders);
    setDetected(nextDetected);
    setRunners(nextRunners);
    setRepoPath(project?.localPath ?? project?.repoRoot ?? "");
    if (nextRunners[0]) {
      setRunnerRepos(nextRunners[0].repos ?? []);
      setAllowedFolders(nextRunners[0].allowedFolders ?? []);
    } else {
      setRunnerRepos([]);
      setAllowedFolders([]);
    }
    sessionStorage.setItem("viocode.runnerToken", tokenResponse.token);
    setRunnerToken(tokenResponse.token);
    if (nextSettings.controlPlaneUrl) {
      setControlPlaneUrl(
        isLoopbackAlias(nextSettings.controlPlaneUrl, window.location)
          ? pageControlPlaneUrl()
          : nextSettings.controlPlaneUrl,
      );
    }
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
  }, [project?.id]);

  async function saveControlPlane() {
    const nextUrl = isLoopbackAlias(controlPlaneUrl, window.location) ? pageControlPlaneUrl() : controlPlaneUrl;
    localStorage.setItem("viocode.controlPlaneUrl", nextUrl);
    setControlPlaneUrl(nextUrl);
    const saved = await api<AppSettings>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ controlPlaneUrl: nextUrl }),
    });
    setSettings(saved);
    setNotice("Control plane URL saved.");
  }

  const runnerServer = hosted
    ? (publicUrl || window.location.origin).replace(/\/$/, "")
    : runnerConnectServer(controlPlaneUrl);
  const installCommand = [
    `curl -fsSL ${shellQuote(`${runnerServer}/runner/install.sh`)} | sh -s --`,
    `--server ${shellQuote(runnerServer)}`,
    runnerToken ? `--token ${shellQuote(runnerToken)}` : null,
    allowFolder.trim() ? `--allow ${shellQuote(allowFolder.trim())}` : `--allow ${shellQuote("~/Projects")}`,
  ]
    .filter(Boolean)
    .join(" ");
  const uninstallCommand = `curl -fsSL ${shellQuote(`${runnerServer}/runner/uninstall.sh`)} | sh`;
  const runnerCommand = [
    "npm run runner -- connect",
    `--server ${runnerServer}`,
    runnerToken ? `--token ${runnerToken}` : null,
    allowFolder.trim() ? `--allow ${allowFolder.trim()}` : "--allow ~/Projects",
  ]
    .filter(Boolean)
    .join(" ");

  async function copyCommand(kind: "install" | "uninstall" | "foreground", command: string, notice: string) {
    await navigator.clipboard.writeText(command);
    setCopied(kind);
    setNotice(notice);
  }

  async function refreshRunners() {
    const [nextRunners, nextDetected] = await Promise.all([
      api<ConnectedRunnerInfo[]>("/api/runners"),
      api<DetectedCli[]>("/api/providers/detect"),
    ]);
    setRunners(nextRunners);
    setDetected(nextDetected);
    setRunnerRepos(nextRunners[0]?.repos ?? []);
    setAllowedFolders(nextRunners[0]?.allowedFolders ?? []);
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
    setNotice("Saved your folder on this computer for the current project.");
  }

  return (
    <section className="h-full overflow-auto">
      <header className="pagehead">
        <div className="crumbs">Workspace</div>
        <h1>Settings</h1>
        <p className="mt-1 text-sm text-muted">Providers and local runtime</p>
      </header>
      <div className="px-5 py-4">
      {settings?.secretWarning ? <p className="mt-2 text-sm text-hold">{settings.secretWarning}</p> : null}
      {error ? <p className="mt-2 text-sm text-deny">{error}</p> : null}
      {notice ? <p className="mt-2 text-sm text-ok">{notice}</p> : null}

      <div className="mt-6 max-w-2xl space-y-6">
        <OrganizationsPanel onChanged={onOrganizationsChanged} onError={setError} onNotice={setNotice} />
        {hosted ? null : (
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
        )}

        <section className="rounded border border-line bg-panel p-4">
          <h2 className="text-sm font-medium">Your folder on this computer</h2>
          <p className="mt-1 text-xs text-muted">
            This is a folder on your own computer, not a path on the Viocode server. Each person in the project sets their own checkout, because teammates keep code in different places. Card work uses this folder. If it is missing, the room shows an error instead of running somewhere else.
          </p>
          {runners[0]?.needsUpgrade ? (
            <p className="mt-2 text-xs text-hold">
              This runner is outdated and still pins one repository. Copy the new install command below and rerun it on your computer.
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
            <button type="button" onClick={() => void attachRepo().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save folder"))} className="rounded border border-signal px-3 py-2 text-sm text-signal">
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
        </section>

        <section className="rounded border border-line bg-panel p-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-medium">Local Runners</h2>
            <button type="button" onClick={() => void refreshRunners().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not refresh runners"))} className="text-xs text-signal">
              Refresh
            </button>
          </div>
          <p className="mt-1 text-xs text-muted">
            Install <code>viocode-runner</code> on the computer that has your Claude Code, Codex, or OpenCode subscription. One runner can serve many projects. The installer asks which folders the runner may use, defaulting to <code>~/Projects</code> when that folder already exists. The server cannot make the runner work outside those folders. Add more later with <code>~/.local/bin/viocode-runner allow /path/to/folder</code>. The running runner picks up the new folder automatically.
          </p>
          {runners.length === 0 ? (
            <p className="mt-3 text-sm text-muted">
              {hosted
                ? "No runner is connected for your account. CLI agents stay idle until you connect viocode-runner from your machine."
                : <>No runner is connected. Local <code>npm run dev</code> still executes CLIs in process when they are on PATH.</>}
            </p>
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
                    Allowed folders: {(runner.allowedFolders ?? []).length > 0 ? runner.allowedFolders.join(", ") : "none reported"}
                  </div>
                  {runner.needsUpgrade ? (
                    <div className="mt-1 text-xs text-hold">Rerun the installer from this page to enable per-project folders.</div>
                  ) : null}
                  <div className="mt-1 font-mono text-xs text-muted">Last seen {new Date(runner.lastSeen).toLocaleString()}</div>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 rounded border border-line bg-ink p-3">
            <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">Install command</div>
            <p className="mt-1 text-xs text-muted">
              Run this on your Mac or Linux machine. It installs the runner, stores the token with owner-only permissions, and starts it in the background. Re-running the command updates the existing install.
            </p>
            <label className="mt-2 block text-xs text-muted">
              Allowed folder on your computer
              <input
                value={allowFolder}
                onChange={(event) => setAllowFolder(event.target.value)}
                className="mt-1 w-full rounded border border-line bg-panel px-3 py-2 text-sm text-paper"
                aria-label="Allowed folder on your computer"
              />
            </label>
            {allowedFolders.length > 0 ? (
              <p className="mt-2 text-xs text-muted">Connected runner allows: {allowedFolders.join(", ")}</p>
            ) : null}
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs text-paper">{installCommand}</pre>
            <button
              type="button"
              onClick={() => void copyCommand("install", installCommand, "Runner install command copied.").catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not copy command"))}
              className="mt-2 rounded border border-signal px-3 py-2 text-sm text-signal"
            >
              {copied === "install" ? "Copied" : "Copy install command"}
            </button>
          </div>
          <div className="mt-3 rounded border border-line bg-ink p-3">
            <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">Uninstall command</div>
            <p className="mt-1 text-xs text-muted">
              Stops the service and removes the installed runner, service definition, stored token, wrapper command, and logs. Repositories and worktrees are left in place. If the control plane is offline, run <code>sh ~/.local/share/viocode-runner/uninstall.sh</code>. Logs live in <code>~/Library/Logs/viocode-runner</code> on macOS and <code>~/.local/state/viocode-runner</code> on Linux.
            </p>
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs text-paper">{uninstallCommand}</pre>
            <button
              type="button"
              onClick={() => void copyCommand("uninstall", uninstallCommand, "Runner uninstall command copied.").catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not copy command"))}
              className="mt-2 rounded border border-signal px-3 py-2 text-sm text-signal"
            >
              {copied === "uninstall" ? "Copied" : "Copy uninstall command"}
            </button>
          </div>
          {hosted ? null : (
          <div className="mt-3 rounded border border-line bg-ink p-3">
            <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">Foreground connect command</div>
            <p className="mt-1 text-xs text-muted">Use this from a Viocode checkout when you want the runner in the current terminal instead of the background service.</p>
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs text-paper">{runnerCommand}</pre>
            <button
              type="button"
              onClick={() => void copyCommand("foreground", runnerCommand, "Runner connect command copied.").catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not copy command"))}
              className="mt-2 rounded border border-signal px-3 py-2 text-sm text-signal"
            >
              {copied === "foreground" ? "Copied" : "Copy command"}
            </button>
          </div>
          )}
        </section>

        <section className="rounded border border-line bg-panel p-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-medium">{hosted ? "Runner CLI subscriptions" : "Local CLI subscriptions"}</h2>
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
              {hosted ? "Detect runner CLIs" : "Detect local CLIs"}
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
              onClick={() => {
                if (!project) return;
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
                onClick={() => {
                  if (!project) return;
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
                  if (!project) return;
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
      </div>
    </section>
  );
}

function OrganizationsPanel({
  onChanged,
  onError,
  onNotice,
}: {
  onChanged: () => void;
  onError: (message: string | null) => void;
  onNotice: (message: string | null) => void;
}) {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [members, setMembers] = useState<OrganizationMember[]>([]);
  const [name, setName] = useState("");
  const [joinName, setJoinName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const selected = organizations.find((org) => org.id === selectedId) ?? organizations.find((org) => org.kind === "organization") ?? organizations[0] ?? null;

  async function load(preferredId?: string) {
    const rows = await api<Organization[]>("/api/organizations");
    setOrganizations(rows);
    const wanted = preferredId ?? selectedId;
    const next = rows.find((org) => org.id === wanted) ?? rows.find((org) => org.kind !== "personal") ?? rows[0];
    if (next) {
      setSelectedId(next.id);
      setMembers(await api<OrganizationMember[]>(`/api/organizations/${next.id}/members`));
    }
  }

  useEffect(() => {
    void load().catch((reason: unknown) => onError(reason instanceof Error ? reason.message : "Could not load organizations"));
  }, []);

  return (
    <section className="rounded border border-line bg-panel p-4">
      <h2 className="text-sm font-medium">Organizations</h2>
      <p className="mt-1 text-xs text-muted">Create a shared workspace, invite members with a code, or join an organization by name and invite code.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {organizations.map((org) => (
          <button
            key={org.id}
            type="button"
            onClick={() => {
              setSelectedId(org.id);
              void api<OrganizationMember[]>(`/api/organizations/${org.id}/members`).then(setMembers);
            }}
            className={`rounded border px-2 py-1 text-xs ${selected?.id === org.id ? "border-signal text-signal" : "border-line text-muted"}`}
          >
            {org.kind === "personal" ? "Personal" : org.name}
          </button>
        ))}
      </div>
      {selected ? (
        <div className="mt-3 space-y-2 text-sm">
          <div>
            {selected.name} · {selected.memberCount} member{selected.memberCount === 1 ? "" : "s"}
          </div>
          {selected.kind !== "personal" && selected.inviteCode ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs">{selected.inviteCode}</span>
              <button
                type="button"
                className="text-xs text-signal"
                onClick={() => {
                  void navigator.clipboard.writeText(selected.inviteCode ?? "");
                  onNotice("Invite code copied.");
                }}
              >
                Copy invite code
              </button>
              {selected.role === "owner" || selected.role === "admin" ? (
                <button
                  type="button"
                  className="text-xs text-signal"
                  onClick={() =>
                    void api<{ inviteCode: string }>(`/api/organizations/${selected.id}/invite-code`, { method: "POST" })
                      .then(async () => {
                        await load();
                        onChanged();
                        onNotice("Invite code regenerated.");
                      })
                      .catch((reason: unknown) => onError(reason instanceof Error ? reason.message : "Could not regenerate the invite code"))
                  }
                >
                  Regenerate
                </button>
              ) : null}
            </div>
          ) : null}
          <ul className="space-y-1">
            {members.map((member) => (
              <li key={member.id} className="font-mono text-xs text-muted">
                {member.displayName} @{member.handle} · {member.role}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <form
        className="mt-4 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void api<Organization>("/api/organizations", { method: "POST", body: JSON.stringify({ name }) })
            .then(async (created) => {
              setName("");
              setSelectedId(created.id);
              await load(created.id);
              onChanged();
              onNotice("Organization created.");
            })
            .catch((reason: unknown) => onError(reason instanceof Error ? reason.message : "Could not create the organization"));
        }}
      >
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="New organization name" className="min-w-0 flex-1 rounded border border-line bg-ink px-3 py-2 text-sm" />
        <button type="submit" className="rounded bg-signal px-3 py-2 text-sm font-medium text-ink">
          Create
        </button>
      </form>
      <form
        className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
        onSubmit={(event) => {
          event.preventDefault();
          void api("/api/organizations/join", { method: "POST", body: JSON.stringify({ name: joinName, code: joinCode }) })
            .then(async () => {
              setJoinName("");
              setJoinCode("");
              await load();
              onChanged();
              onNotice("Joined organization.");
            })
            .catch((reason: unknown) => onError(reason instanceof Error ? reason.message : "Could not join the organization"));
        }}
      >
        <input value={joinName} onChange={(event) => setJoinName(event.target.value)} placeholder="Organization name" aria-label="Organization name" className="rounded border border-line bg-ink px-3 py-2 text-sm" />
        <input value={joinCode} onChange={(event) => setJoinCode(event.target.value)} placeholder="Invite code" aria-label="Invite code" className="rounded border border-line bg-ink px-3 py-2 text-sm" />
        <button type="submit" className="rounded border border-signal px-3 py-2 text-sm text-signal">
          Join organization
        </button>
      </form>
    </section>
  );
}
