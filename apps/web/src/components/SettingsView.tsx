import { useEffect, useState } from "react";
import {
  api,
  type AppSettings,
  type AuthSessionInfo,
  type ConnectedRunnerInfo,
  type DetectedCli,
  type Organization,
  type OrganizationMember,
  type Project,
  type ProviderConfig,
  type UserAccount,
} from "../api";
import { isLoopbackAlias, pageControlPlaneUrl, runnerConnectServer } from "../control-plane";
import { isOrgAdminRole, type SettingsArea } from "../settings-nav";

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
  organization,
  user,
  hosted = false,
  publicUrl = null,
  area,
  focusRunners = false,
  onArea,
  onOpenBoardSettings,
  onOrganizationsChanged,
  onUserChanged,
}: {
  project: Project | null;
  organization: Organization | null;
  user: UserAccount;
  hosted?: boolean;
  publicUrl?: string | null;
  area: SettingsArea;
  focusRunners?: boolean;
  onArea: (area: SettingsArea) => void;
  onOpenBoardSettings: () => void;
  onOrganizationsChanged: () => void;
  onUserChanged: (user: UserAccount) => void;
}) {
  const admin = isOrgAdminRole(organization?.role);
  const activeArea = area === "organization" && admin ? "organization" : "personal";

  useEffect(() => {
    if (!focusRunners) return;
    document.getElementById("personal-runners")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [focusRunners, activeArea]);

  return (
    <section className="h-full overflow-auto">
      <header className="pagehead">
        <div className="crumbs">Workspace</div>
        <h1>{activeArea === "organization" ? "Organization settings" : "Settings"}</h1>
        <p className="mt-1 text-sm text-muted">
          {activeArea === "organization" ? "Admin controls for this workspace" : "Your profile and runners"}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className={`rounded border px-2 py-1 text-xs ${activeArea === "personal" ? "border-signal text-signal" : "border-line text-muted"}`}
            onClick={() => onArea("personal")}
          >
            Personal
          </button>
          {admin ? (
            <button
              type="button"
              className={`rounded border px-2 py-1 text-xs ${activeArea === "organization" ? "border-signal text-signal" : "border-line text-muted"}`}
              onClick={() => onArea("organization")}
            >
              Organization
            </button>
          ) : null}
          {project ? (
            <button type="button" className="rounded border border-line px-2 py-1 text-xs text-muted" onClick={onOpenBoardSettings}>
              Board settings for {project.name}
            </button>
          ) : null}
        </div>
      </header>
      {activeArea === "organization" ? (
        <OrganizationSettings
          organization={organization}
          hosted={hosted}
          onOrganizationsChanged={onOrganizationsChanged}
        />
      ) : (
        <PersonalSettings
          user={user}
          hosted={hosted}
          publicUrl={publicUrl}
          admin={admin}
          onOrganizationsChanged={onOrganizationsChanged}
          onUserChanged={onUserChanged}
        />
      )}
    </section>
  );
}

function PersonalSettings({
  user,
  hosted,
  publicUrl,
  admin,
  onOrganizationsChanged,
  onUserChanged,
}: {
  user: UserAccount;
  hosted: boolean;
  publicUrl: string | null;
  admin: boolean;
  onOrganizationsChanged: () => void;
  onUserChanged: (user: UserAccount) => void;
}) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [detected, setDetected] = useState<DetectedCli[]>([]);
  const [runners, setRunners] = useState<ConnectedRunnerInfo[]>([]);
  const [runnerToken, setRunnerToken] = useState<string | null>(null);
  const [copied, setCopied] = useState<"install" | "uninstall" | "foreground" | null>(null);
  const [controlPlaneUrl, setControlPlaneUrl] = useState(localStorage.getItem("viocode.controlPlaneUrl") ?? pageControlPlaneUrl());
  const [allowFolder, setAllowFolder] = useState("~/Projects");
  const [allowedFolders, setAllowedFolders] = useState<string[]>([]);
  const [displayName, setDisplayName] = useState(user.displayName);
  const [handle, setHandle] = useState(user.handle);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    const storedToken = sessionStorage.getItem("viocode.runnerToken");
    const [nextSettings, nextDetected, nextRunners, tokenResponse] = await Promise.all([
      api<AppSettings>("/api/settings"),
      api<DetectedCli[]>("/api/providers/detect"),
      api<ConnectedRunnerInfo[]>("/api/runners"),
      storedToken
        ? Promise.resolve({ token: storedToken })
        : api<{ token: string }>("/api/auth/tokens", { method: "POST", body: JSON.stringify({}) }),
    ]);
    setSettings(nextSettings);
    setDetected(nextDetected);
    setRunners(nextRunners);
    setAllowedFolders(nextRunners[0]?.allowedFolders ?? []);
    sessionStorage.setItem("viocode.runnerToken", tokenResponse.token);
    setRunnerToken(tokenResponse.token);
    if (nextSettings.controlPlaneUrl) {
      setControlPlaneUrl(
        isLoopbackAlias(nextSettings.controlPlaneUrl, window.location) ? pageControlPlaneUrl() : nextSettings.controlPlaneUrl,
      );
    }
  }

  useEffect(() => {
    setDisplayName(user.displayName);
    setHandle(user.handle);
  }, [user.displayName, user.handle]);

  useEffect(() => {
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load settings"));
  }, []);

  async function saveProfile() {
    const saved = await api<AuthSessionInfo>("/api/auth/me", {
      method: "PATCH",
      body: JSON.stringify({ displayName, handle }),
    });
    onUserChanged(saved.user);
    setNotice("Profile saved.");
  }

  async function saveControlPlane() {
    const nextUrl = isLoopbackAlias(controlPlaneUrl, window.location) ? pageControlPlaneUrl() : controlPlaneUrl;
    localStorage.setItem("viocode.controlPlaneUrl", nextUrl);
    setControlPlaneUrl(nextUrl);
    if (admin) {
      const saved = await api<AppSettings>("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ controlPlaneUrl: nextUrl }),
      });
      setSettings(saved);
    }
    setNotice("Control plane URL saved.");
  }

  const runnerServer = hosted ? (publicUrl || window.location.origin).replace(/\/$/, "") : runnerConnectServer(controlPlaneUrl);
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

  async function copyCommand(kind: "install" | "uninstall" | "foreground", command: string, noticeText: string) {
    await navigator.clipboard.writeText(command);
    setCopied(kind);
    setNotice(noticeText);
  }

  async function refreshRunners() {
    const [nextRunners, nextDetected] = await Promise.all([
      api<ConnectedRunnerInfo[]>("/api/runners"),
      api<DetectedCli[]>("/api/providers/detect"),
    ]);
    setRunners(nextRunners);
    setDetected(nextDetected);
    setAllowedFolders(nextRunners[0]?.allowedFolders ?? []);
  }

  return (
    <div className="px-5 py-4">
      {settings?.secretWarning ? <p className="mt-2 text-sm text-hold">{settings.secretWarning}</p> : null}
      {error ? <p className="mt-2 text-sm text-deny">{error}</p> : null}
      {notice ? <p className="mt-2 text-sm text-ok">{notice}</p> : null}

      <div className="mt-6 max-w-2xl space-y-6">
        <section className="rounded border border-line bg-panel p-4">
          <h2 className="text-sm font-medium">Profile</h2>
          <p className="mt-1 text-xs text-muted">Your name and handle are visible to teammates. Email stays on the account.</p>
          <div className="mt-3 grid gap-2">
            <label className="text-xs text-muted">
              Display name
              <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
            </label>
            <label className="text-xs text-muted">
              Handle
              <input value={handle} onChange={(event) => setHandle(event.target.value)} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
            </label>
            <label className="text-xs text-muted">
              Email
              <input value={user.email} readOnly className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-muted" />
            </label>
            <button
              type="button"
              onClick={() => void saveProfile().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save profile"))}
              className="rounded bg-signal px-3 py-2 text-sm font-medium text-ink"
            >
              Save profile
            </button>
          </div>
        </section>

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

        <section id="personal-runners" className="rounded border border-line bg-panel p-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-medium">Local Runners</h2>
            <button type="button" onClick={() => void refreshRunners().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not refresh runners"))} className="text-xs text-signal">
              Refresh
            </button>
          </div>
          <p className="mt-1 text-xs text-muted">
            Install <code>viocode-runner</code> on the computer that has your Claude Code, Codex, or OpenCode subscription. One runner can serve many projects. The installer asks which folders the runner may use, defaulting to <code>~/Projects</code> when that folder already exists. The server cannot make the runner work outside those folders. Add more later with <code>~/.local/bin/viocode-runner allow /path/to/folder</code>. The running runner picks up the new folder automatically. The default permission maximum is <code>full</code>, which lets card work edit files and run ordinary project commands. Keep the stricter <code>workspace</code> level with <code>~/.local/bin/viocode-runner permissions workspace</code> if you want the older allowlist. Chat jobs stay at <code>read</code>. The server cannot grant more than this local maximum. Agent jobs stay inside Viocode and block detached session tools such as <code>hc</code>, <code>tmux</code>, and nested CLI launches. Add another blocked command with <code>~/.local/bin/viocode-runner block add &lt;command&gt;</code>.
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
                  <div className="mt-1 font-mono text-xs text-muted">
                    Permission maximum: {runner.permissionLevel ?? "unknown on this runner"}
                  </div>
                  <div className="mt-1 font-mono text-xs text-muted">
                    Version: {runner.version ?? "unknown on this runner"}
                    {runner.autoUpdate === false ? " · automatic updates off" : ""}
                  </div>
                  {runner.needsUpgrade || runner.canSelfUpdate === false ? (
                    <div className="mt-1 text-xs text-hold">
                      This runner is too old to update itself. Copy the install command from this page and rerun it on your computer. Then use <code>~/.local/bin/viocode-runner permissions</code> to view or change the local maximum.
                    </div>
                  ) : (
                    <div className="mt-1 text-xs text-muted">
                      Change the maximum with <code>~/.local/bin/viocode-runner permissions read</code>, <code>workspace</code>, or <code>full</code>. Chat jobs stay at <code>read</code>. Card jobs use this local maximum. This runner updates itself when a newer bundle is available. Run <code>~/.local/bin/viocode-runner update</code> to update now, or <code>~/.local/bin/viocode-runner update --disable</code> to opt out.
                    </div>
                  )}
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
      </div>
    </div>
  );
}

function OrganizationSettings({
  organization,
  hosted,
  onOrganizationsChanged,
}: {
  organization: Organization | null;
  hosted: boolean;
  onOrganizationsChanged: () => void;
}) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [members, setMembers] = useState<OrganizationMember[]>([]);
  const [embeddingProvider, setEmbeddingProvider] = useState<AppSettings["embeddingProvider"]>("hash");
  const [embeddingModel, setEmbeddingModel] = useState("");
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const adminCount = members.filter((member) => member.role === "owner" || member.role === "admin").length;

  async function load() {
    const [nextSettings, nextProviders] = await Promise.all([
      api<AppSettings>("/api/settings"),
      api<ProviderConfig[]>("/api/providers"),
    ]);
    setSettings(nextSettings);
    setProviders(nextProviders);
    setEmbeddingProvider(nextSettings.embeddingProvider);
    setEmbeddingModel(nextSettings.embeddingModel ?? "");
    setOllamaBaseUrl(nextSettings.ollamaBaseUrl ?? "");
    if (organization) setMembers(await api<OrganizationMember[]>(`/api/organizations/${organization.id}/members`));
  }

  useEffect(() => {
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load organization settings"));
  }, [organization?.id]);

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

  async function saveEmbeddings() {
    const saved = await api<AppSettings>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({
        embeddingProvider,
        embeddingModel: embeddingModel.trim() || null,
        ollamaBaseUrl: ollamaBaseUrl.trim() || null,
      }),
    });
    setSettings(saved);
    setNotice("Embedding settings saved.");
  }

  return (
    <div className="px-5 py-4">
      {settings?.secretWarning ? <p className="mt-2 text-sm text-hold">{settings.secretWarning}</p> : null}
      {error ? <p className="mt-2 text-sm text-deny">{error}</p> : null}
      {notice ? <p className="mt-2 text-sm text-ok">{notice}</p> : null}
      <div className="mt-6 max-w-2xl space-y-6">
        <section className="rounded border border-line bg-panel p-4">
          <h2 className="text-sm font-medium">Members and invites</h2>
          <p className="mt-1 text-xs text-muted">
            {organization?.kind === "personal"
              ? "Your personal workspace keeps you as admin."
              : "Invite people with a code, then promote, demote, or remove members. The last admin cannot be removed or demoted."}
          </p>
          {organization && organization.kind !== "personal" && organization.inviteCode ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs">{organization.inviteCode}</span>
              <button
                type="button"
                className="text-xs text-signal"
                onClick={() => {
                  void navigator.clipboard.writeText(organization.inviteCode ?? "");
                  setNotice("Invite code copied.");
                }}
              >
                Copy invite code
              </button>
              <button
                type="button"
                className="text-xs text-signal"
                onClick={() =>
                  void api<{ inviteCode: string }>(`/api/organizations/${organization.id}/invite-code`, { method: "POST" })
                    .then(async () => {
                      onOrganizationsChanged();
                      setNotice("Invite code regenerated.");
                    })
                    .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not regenerate the invite code"))
                }
              >
                Regenerate
              </button>
            </div>
          ) : null}
          <ul className="mt-3 space-y-2">
            {members.map((member) => (
              <li key={member.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-line px-3 py-2 text-sm">
                <span>
                  {member.displayName} @{member.handle} · {member.role}
                </span>
                <span className="flex gap-2">
                  {member.role === "owner" ? null : member.role === "member" ? (
                    <button
                      type="button"
                      className="text-xs text-signal"
                      onClick={() =>
                        void api(`/api/organizations/${organization?.id}/members/${member.userId}`, {
                          method: "PATCH",
                          body: JSON.stringify({ role: "admin" }),
                        })
                          .then(async () => {
                            if (organization) setMembers(await api<OrganizationMember[]>(`/api/organizations/${organization.id}/members`));
                            onOrganizationsChanged();
                            setNotice("Member promoted.");
                          })
                          .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not promote member"))
                      }
                    >
                      Promote
                    </button>
                  ) : adminCount > 1 ? (
                    <button
                      type="button"
                      className="text-xs text-signal"
                      onClick={() =>
                        void api(`/api/organizations/${organization?.id}/members/${member.userId}`, {
                          method: "PATCH",
                          body: JSON.stringify({ role: "member" }),
                        })
                          .then(async () => {
                            if (organization) setMembers(await api<OrganizationMember[]>(`/api/organizations/${organization.id}/members`));
                            onOrganizationsChanged();
                            setNotice("Member demoted.");
                          })
                          .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not demote member"))
                      }
                    >
                      Demote
                    </button>
                  ) : null}
                  {member.role !== "owner" && (member.role === "member" || adminCount > 1) ? (
                  <button
                    type="button"
                    className="text-xs text-deny"
                    onClick={() =>
                      void api(`/api/organizations/${organization?.id}/members/${member.userId}`, { method: "DELETE" })
                        .then(async () => {
                          if (organization) setMembers(await api<OrganizationMember[]>(`/api/organizations/${organization.id}/members`));
                          onOrganizationsChanged();
                          setNotice("Member removed.");
                        })
                        .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not remove member"))
                    }
                  >
                    Remove
                  </button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded border border-line bg-panel p-4">
          <h2 className="text-sm font-medium">API keys</h2>
          <p className="mt-1 text-xs text-muted">Keys are encrypted at rest. The UI only shows a masked preview. Members cannot see these secrets.</p>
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

        <section className="rounded border border-line bg-panel p-4">
          <h2 className="text-sm font-medium">Embeddings</h2>
          <p className="mt-1 text-xs text-muted">Shared memory search uses this provider for the workspace.</p>
          <div className="mt-3 grid gap-2">
            <label className="text-xs text-muted">
              Provider
              <select
                value={embeddingProvider}
                onChange={(event) => setEmbeddingProvider(event.target.value as AppSettings["embeddingProvider"])}
                className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper"
              >
                <option value="hash">Local hash</option>
                <option value="openai">OpenAI</option>
                <option value="ollama">Ollama</option>
              </select>
            </label>
            <label className="text-xs text-muted">
              Model
              <input value={embeddingModel} onChange={(event) => setEmbeddingModel(event.target.value)} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
            </label>
            <label className="text-xs text-muted">
              Ollama base URL
              <input value={ollamaBaseUrl} onChange={(event) => setOllamaBaseUrl(event.target.value)} className="mt-1 w-full rounded border border-line bg-ink px-3 py-2 text-sm text-paper" />
            </label>
            <button type="button" onClick={() => void saveEmbeddings().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save embeddings"))} className="rounded bg-signal px-3 py-2 text-sm font-medium text-ink">
              Save embeddings
            </button>
          </div>
          {hosted ? <p className="mt-2 text-xs text-muted">Hosted mode still requires https URLs that do not resolve to private addresses.</p> : null}
        </section>

        <section className="rounded border border-line bg-panel p-4">
          <h2 className="text-sm font-medium">Agents</h2>
          <p className="mt-1 text-xs text-muted">Create, edit, and delete agents from the Agents page. Members can still see and use agents.</p>
        </section>
      </div>
    </div>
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
      <p className="mt-1 text-xs text-muted">Create a shared workspace, or join an organization by name and invite code. Admins manage members from Organization settings.</p>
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
            {selected.name} · {selected.memberCount} member{selected.memberCount === 1 ? "" : "s"} · {selected.role}
          </div>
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
