import { useEffect, useRef, useState } from "react";
import { api, uploadForm, type AgentMemory, type AgentProfile, type Project, type ProjectAgentRole } from "../api";
import { AgentAvatar, RolePill } from "./AgentAvatar";

const PROVIDERS = ["mock", "cli-claude", "api-claude", "cli-codex", "api-codex", "api-openai", "cli-opencode"] as const;
const ROLE_SUGGESTIONS = ["Coder", "DevOps", "Sysadmin", "Reviewer", "Architect"] as const;

export function AgentsView({ project }: { project: Project | null }) {
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [roles, setRoles] = useState<ProjectAgentRole[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selected = agents.find((agent) => agent.id === selectedId) ?? agents[0] ?? null;

  async function load() {
    const rows = await api<AgentProfile[]>("/api/agent-profiles");
    setAgents(rows);
    if (!selectedId && rows[0]) setSelectedId(rows[0].id);
    if (project) setRoles(await api<ProjectAgentRole[]>(`/api/projects/${project.id}/agent-roles`));
    else setRoles([]);
  }

  useEffect(() => {
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load agents"));
  }, [project?.id]);

  return (
    <section className="grid h-full min-h-0 grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="border-b border-line bg-panel lg:border-r lg:border-b-0">
        <div className="px-4 py-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">Agents</div>
          <h1 className="text-lg font-semibold">Profiles</h1>
        </div>
        <div className="space-y-1 px-2 pb-3">
          {agents.map((agent) => {
            const role = roles.find((item) => item.agentId === agent.id);
            return (
              <button
                key={agent.id}
                type="button"
                onClick={() => setSelectedId(agent.id)}
                className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm ${selected?.id === agent.id ? "bg-panel-2" : "text-muted hover:text-paper"}`}
              >
                <AgentAvatar name={agent.name} avatarUrl={agent.avatarUrl} size={24} />
                <span className="min-w-0 flex-1 truncate">@{agent.handle}</span>
                <RolePill role={role?.role} />
              </button>
            );
          })}
        </div>
        <CreateAgentForm
          onCreated={async (agent) => {
            await load();
            setSelectedId(agent.id);
          }}
        />
      </aside>
      <div className="min-h-0 overflow-auto p-4">
        {error ? <p className="text-sm text-deny">{error}</p> : null}
        {selected ? (
          <AgentEditor
            agent={selected}
            project={project}
            role={roles.find((item) => item.agentId === selected.id) ?? null}
            onChanged={load}
            onDeleted={async () => {
              setSelectedId(null);
              await load();
            }}
          />
        ) : (
          <p className="text-sm text-muted">Create an agent profile to get started.</p>
        )}
      </div>
    </section>
  );
}

function CreateAgentForm({ onCreated }: { onCreated: (agent: AgentProfile) => Promise<void> }) {
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  return (
    <form
      className="space-y-2 border-t border-line px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        void api<AgentProfile>("/api/agent-profiles", {
          method: "POST",
          body: JSON.stringify({ name, handle, provider: "mock", instructions: "" }),
        }).then(onCreated);
        setName("");
        setHandle("");
      }}
    >
      <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" className="w-full rounded border border-line bg-ink px-2 py-1 text-sm" />
      <input value={handle} onChange={(event) => setHandle(event.target.value)} placeholder="@handle" className="w-full rounded border border-line bg-ink px-2 py-1 text-sm" />
      <button type="submit" className="rounded bg-signal px-2 py-1 text-sm font-medium text-ink">
        Add agent
      </button>
    </form>
  );
}

function AgentEditor({
  agent,
  project,
  role,
  onChanged,
  onDeleted,
}: {
  agent: AgentProfile;
  project: Project | null;
  role: ProjectAgentRole | null;
  onChanged: () => Promise<void>;
  onDeleted: () => Promise<void>;
}) {
  const [tab, setTab] = useState<"profile" | "memory">("profile");
  const [name, setName] = useState(agent.name);
  const [handle, setHandle] = useState(agent.handle);
  const [provider, setProvider] = useState(agent.provider);
  const [model, setModel] = useState(agent.model ?? "");
  const [instructions, setInstructions] = useState(agent.instructions);
  const [avatarUrlDraft, setAvatarUrlDraft] = useState(agent.avatarUrl?.startsWith("http") ? agent.avatarUrl : "");
  const [preview, setPreview] = useState<string | null>(agent.avatarUrl);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [envKey, setEnvKey] = useState("");
  const [envValue, setEnvValue] = useState("");
  const [roleName, setRoleName] = useState(role?.role ?? "");
  const [responsibilities, setResponsibilities] = useState(role?.responsibilities ?? "");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setName(agent.name);
    setHandle(agent.handle);
    setProvider(agent.provider);
    setModel(agent.model ?? "");
    setInstructions(agent.instructions);
    setAvatarUrlDraft(agent.avatarUrl?.startsWith("http") ? agent.avatarUrl : "");
    setPreview(agent.avatarUrl);
    setRoleName(role?.role ?? "");
    setResponsibilities(role?.responsibilities ?? "");
  }, [agent, role]);

  async function save() {
    await api(`/api/agent-profiles/${agent.id}`, {
      method: "PATCH",
      body: JSON.stringify({ name, handle, provider, model: model || null, instructions }),
    });
    await onChanged();
  }

  return (
    <div className="space-y-5">
      <div className="flex gap-2">
        <TabButton active={tab === "profile"} onClick={() => setTab("profile")}>
          Profile
        </TabButton>
        <TabButton active={tab === "memory"} onClick={() => setTab("memory")}>
          Memory
        </TabButton>
      </div>

      {tab === "profile" ? (
        <>
          <div className="flex flex-wrap items-center gap-4">
            <AgentAvatar name={name || agent.name} avatarUrl={preview} size={72} />
            <div className="space-y-2">
              <label className="block text-xs text-muted">
                Upload picture
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="mt-1 block text-sm"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    setPreview(URL.createObjectURL(file));
                    const form = new FormData();
                    form.set("file", file);
                    void uploadForm<AgentProfile>(`/api/agent-profiles/${agent.id}/avatar`, form)
                      .then(async (updated) => {
                        setPreview(updated.avatarUrl);
                        if (fileInput.current) fileInput.current.value = "";
                        await onChanged();
                      })
                      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not upload"));
                  }}
                />
              </label>
              <form
                className="flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void api<AgentProfile>(`/api/agent-profiles/${agent.id}/avatar`, {
                    method: "POST",
                    body: JSON.stringify({ avatarUrl: avatarUrlDraft }),
                  })
                    .then(async (updated) => {
                      setPreview(updated.avatarUrl);
                      await onChanged();
                    })
                    .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not set image URL"));
                }}
              >
                <input
                  value={avatarUrlDraft}
                  onChange={(event) => setAvatarUrlDraft(event.target.value)}
                  placeholder="https:// image URL"
                  className="rounded border border-line bg-ink px-2 py-1 text-sm"
                />
                <button type="submit" className="rounded border border-line px-2 py-1 text-sm">
                  Use URL
                </button>
              </form>
              {agent.avatarUrl ? (
                <button
                  type="button"
                  className="text-xs text-deny"
                  onClick={() =>
                    void api(`/api/agent-profiles/${agent.id}/avatar`, { method: "DELETE" }).then(async () => {
                      setPreview(null);
                      setAvatarUrlDraft("");
                      if (fileInput.current) fileInput.current.value = "";
                      await onChanged();
                    })
                  }
                >
                  Remove picture
                </button>
              ) : null}
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-xs text-muted">
              Name
              <input value={name} onChange={(event) => setName(event.target.value)} className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 text-sm text-paper" />
            </label>
            <label className="text-xs text-muted">
              Handle
              <input value={handle} onChange={(event) => setHandle(event.target.value)} className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 text-sm text-paper" />
            </label>
            <label className="text-xs text-muted">
              Provider
              <select value={provider} onChange={(event) => setProvider(event.target.value)} className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 text-sm text-paper">
                {PROVIDERS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-muted">
              Model
              <input value={model} onChange={(event) => setModel(event.target.value)} className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 text-sm text-paper" />
            </label>
          </div>
          <label className="block text-xs text-muted">
            Instructions
            <textarea value={instructions} onChange={(event) => setInstructions(event.target.value)} rows={6} className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 text-sm text-paper" />
          </label>
          {project ? (
            <section className="space-y-2 rounded border border-line p-3">
              <h2 className="text-sm font-medium">Role on {project.name}</h2>
              <div className="flex flex-wrap gap-2">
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
                  onClick={() => {
                    if (!roleName) {
                      if (!role) return;
                      void api(`/api/projects/${project.id}/agent-roles/${agent.id}`, { method: "DELETE" })
                        .then(onChanged)
                        .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not clear the role"));
                      return;
                    }
                    void api(`/api/projects/${project.id}/agent-roles/${agent.id}`, {
                      method: "PUT",
                      body: JSON.stringify({ role: roleName, responsibilities }),
                    })
                      .then(onChanged)
                      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save the role"));
                  }}
                >
                  Save role
                </button>
              </div>
            </section>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void save().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save"))} className="rounded bg-signal px-3 py-1.5 text-sm font-medium text-ink">
              Save profile
            </button>
            <button
              type="button"
              onClick={() => {
                if (!window.confirm(`Delete agent @${agent.handle}? Chat history stays in the rooms.`)) return;
                void api(`/api/agent-profiles/${agent.id}`, { method: "DELETE" })
                  .then(onDeleted)
                  .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not delete the agent"));
              }}
              className="rounded border border-deny px-3 py-1.5 text-sm text-deny"
            >
              Delete agent
            </button>
          </div>

          <section>
            <h2 className="text-sm font-medium">Environment variables</h2>
            <ul className="mt-2 space-y-1">
              {agent.envVars.map((item) => (
                <li key={item.id} className="flex items-center justify-between rounded border border-line px-2 py-1 font-mono text-xs">
                  <span>
                    {item.key}={item.valuePreview}
                  </span>
                  <button type="button" className="text-deny" onClick={() => void api(`/api/agent-profiles/${agent.id}/env/${item.key}`, { method: "DELETE" }).then(onChanged)}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
            <form
              className="mt-2 flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void api(`/api/agent-profiles/${agent.id}/env`, {
                  method: "PUT",
                  body: JSON.stringify({ key: envKey, value: envValue }),
                }).then(async () => {
                  setEnvKey("");
                  setEnvValue("");
                  await onChanged();
                });
              }}
            >
              <input value={envKey} onChange={(event) => setEnvKey(event.target.value)} placeholder="BITBUCKET_TOKEN" className="rounded border border-line bg-ink px-2 py-1 text-sm" />
              <input value={envValue} onChange={(event) => setEnvValue(event.target.value)} placeholder="value" type="password" className="rounded border border-line bg-ink px-2 py-1 text-sm" />
              <button type="submit" className="rounded border border-signal px-2 py-1 text-sm text-signal">
                Add
              </button>
            </form>
          </section>
        </>
      ) : (
        <MemoryTab agentId={agent.id} />
      )}
      {error ? <p className="text-sm text-deny">{error}</p> : null}
    </div>
  );
}

function MemoryTab({ agentId }: { agentId: string }) {
  const [consciousness, setConsciousness] = useState<AgentMemory[]>([]);
  const [memories, setMemories] = useState<AgentMemory[]>([]);
  const [coreText, setCoreText] = useState("");
  const [memoryText, setMemoryText] = useState("");
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");

  async function load() {
    const [core, lookup] = await Promise.all([
      api<AgentMemory[]>(`/api/agent-profiles/${agentId}/memories?tier=consciousness`),
      api<AgentMemory[]>(`/api/agent-profiles/${agentId}/memories?tier=memory`),
    ]);
    setConsciousness(core);
    setMemories(lookup.filter((item) => !item.tags.includes("run")));
  }

  useEffect(() => {
    void load();
  }, [agentId]);

  return (
    <div className="space-y-6">
      <section>
        <h2 className="text-sm font-medium">Consciousness</h2>
        <p className="mt-1 text-xs text-muted">Core memory, always in context.</p>
        <form
          className="mt-2 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void api(`/api/agent-profiles/${agentId}/memories`, {
              method: "POST",
              body: JSON.stringify({ text: coreText, tier: "consciousness" }),
            }).then(async () => {
              setCoreText("");
              await load();
            });
          }}
        >
          <input value={coreText} onChange={(event) => setCoreText(event.target.value)} placeholder="Add a core fact" className="min-w-0 flex-1 rounded border border-line bg-ink px-2 py-1 text-sm" />
          <button type="submit" className="rounded bg-signal px-2 py-1 text-sm font-medium text-ink">
            Add
          </button>
        </form>
        <MemoryList
          memories={consciousness}
          editingId={editingId}
          editText={editText}
          onEdit={(memory) => {
            setEditingId(memory.id);
            setEditText(memory.text);
          }}
          onEditText={setEditText}
          onSave={async () => {
            if (!editingId) return;
            await api(`/api/memories/${editingId}`, { method: "PATCH", body: JSON.stringify({ text: editText }) });
            setEditingId(null);
            await load();
          }}
          onDelete={async (id) => {
            await api(`/api/memories/${id}`, { method: "DELETE" });
            await load();
          }}
        />
      </section>

      <section>
        <h2 className="text-sm font-medium">Memories</h2>
        <p className="mt-1 text-xs text-muted">Lookup memories, retrieved as needed.</p>
        <form
          className="mt-2 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!query.trim()) {
              void load();
              return;
            }
            void api<AgentMemory[]>(`/api/agent-profiles/${agentId}/memories/search`, {
              method: "POST",
              body: JSON.stringify({ query, tier: "memory" }),
            }).then((rows) => setMemories(rows.filter((item) => !item.tags.includes("run"))));
          }}
        >
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search memories" className="min-w-0 flex-1 rounded border border-line bg-ink px-2 py-1 text-sm" />
          <button type="submit" className="rounded border border-line px-2 py-1 text-sm">
            Search
          </button>
        </form>
        <form
          className="mt-2 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void api(`/api/agent-profiles/${agentId}/memories`, {
              method: "POST",
              body: JSON.stringify({ text: memoryText, tier: "memory" }),
            }).then(async () => {
              setMemoryText("");
              await load();
            });
          }}
        >
          <input value={memoryText} onChange={(event) => setMemoryText(event.target.value)} placeholder="Add a memory" className="min-w-0 flex-1 rounded border border-line bg-ink px-2 py-1 text-sm" />
          <button type="submit" className="rounded bg-signal px-2 py-1 text-sm font-medium text-ink">
            Store
          </button>
        </form>
        <MemoryList
          memories={memories}
          editingId={editingId}
          editText={editText}
          onEdit={(memory) => {
            setEditingId(memory.id);
            setEditText(memory.text);
          }}
          onEditText={setEditText}
          onSave={async () => {
            if (!editingId) return;
            await api(`/api/memories/${editingId}`, { method: "PATCH", body: JSON.stringify({ text: editText }) });
            setEditingId(null);
            await load();
          }}
          onDelete={async (id) => {
            await api(`/api/memories/${id}`, { method: "DELETE" });
            await load();
          }}
        />
      </section>
    </div>
  );
}

function MemoryList({
  memories,
  editingId,
  editText,
  onEdit,
  onEditText,
  onSave,
  onDelete,
}: {
  memories: AgentMemory[];
  editingId: string | null;
  editText: string;
  onEdit: (memory: AgentMemory) => void;
  onEditText: (value: string) => void;
  onSave: () => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  return (
    <ul className="mt-3 space-y-2">
      {memories.map((memory) => (
        <li key={memory.id} className="rounded border border-line px-3 py-2 text-sm">
          {editingId === memory.id ? (
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void onSave();
              }}
            >
              <input value={editText} onChange={(event) => onEditText(event.target.value)} className="min-w-0 flex-1 rounded border border-line bg-ink px-2 py-1 text-sm" />
              <button type="submit" className="text-xs text-signal">
                Save
              </button>
            </form>
          ) : (
            <div className="flex justify-between gap-2">
              <p>{memory.text}</p>
              <div className="flex gap-2">
                <button type="button" className="text-xs text-muted hover:text-paper" onClick={() => onEdit(memory)}>
                  Edit
                </button>
                <button type="button" className="text-xs text-deny" onClick={() => void onDelete(memory.id)}>
                  Delete
                </button>
              </div>
            </div>
          )}
          {memory.score !== undefined ? <p className="mt-1 font-mono text-[10px] text-muted">score {memory.score.toFixed(3)}</p> : null}
        </li>
      ))}
    </ul>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded px-3 py-1 text-sm ${active ? "bg-panel-2 text-paper" : "text-muted hover:text-paper"}`}
    >
      {children}
    </button>
  );
}
