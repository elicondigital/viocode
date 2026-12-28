import { useEffect, useState } from "react";
import { api, type AppSettings, type DetectedCli, type Project, type ProviderConfig } from "../api";
import { desktop } from "../desktop";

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
  const [controlPlaneUrl, setControlPlaneUrl] = useState(localStorage.getItem("viocode.controlPlaneUrl") ?? "http://127.0.0.1:8787");
  const [repoPath, setRepoPath] = useState(project.repoRoot ?? "");
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    const [nextSettings, nextProviders, nextDetected] = await Promise.all([
      api<AppSettings>("/api/settings"),
      api<ProviderConfig[]>("/api/providers"),
      api<DetectedCli[]>("/api/providers/detect"),
    ]);
    setSettings(nextSettings);
    setProviders(nextProviders);
    setDetected(nextDetected);
    if (nextSettings.controlPlaneUrl) setControlPlaneUrl(nextSettings.controlPlaneUrl);
  }

  useEffect(() => {
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load settings"));
  }, [project.id]);

  async function saveControlPlane() {
    localStorage.setItem("viocode.controlPlaneUrl", controlPlaneUrl);
    await desktop()?.setControlPlaneUrl(controlPlaneUrl);
    const saved = await api<AppSettings>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ controlPlaneUrl }),
    });
    setSettings(saved);
    setNotice("Control plane URL saved.");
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
    const picked = (await desktop()?.pickDirectory()) ?? repoPath;
    if (!picked) return;
    setRepoPath(picked);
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
          <p className="mt-1 text-xs text-muted">Point the desktop or web client at localhost or a self-hosted Viocode server.</p>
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
          <p className="mt-1 text-xs text-muted">Each card gets an isolated worktree under this checkout.</p>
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
