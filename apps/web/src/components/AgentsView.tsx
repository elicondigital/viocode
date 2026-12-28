import { useEffect, useState } from "react";
import { api, type AgentMemory, type AgentProfile } from "../api";

const PROVIDERS = ["mock", "cli-claude", "api-claude", "cli-codex", "api-codex", "api-openai", "cli-opencode"] as const;

export function AgentsView() {
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selected = agents.find((agent) => agent.id === selectedId) ?? agents[0] ?? null;

  async function load() {
    const rows = await api<AgentProfile[]>("/api/agent-profiles");
    setAgents(rows);
    if (!selectedId && rows[0]) setSelectedId(rows[0].id);
  }

  useEffect(() => {
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load agents"));
  }, []);

  return (
    <section className="grid h-full min-h-0 grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="border-b border-line bg-panel lg:border-r lg:border-b-0">
        <div className="px-4 py-3">
          <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">Agents</div>
          <h1 className="text-lg font-semibold">Profiles</h1>
        </div>
        <div className="space-y-1 px-2 pb-3">
          {agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              onClick={() => setSelectedId(agent.id)}
              className={`block w-full rounded px-2 py-1.5 text-left text-sm ${selected?.id === agent.id ? "bg-panel-2" : "text-muted hover:text-paper"}`}
            >
              @{agent.handle}
              <span className="ml-2 font-mono text-[10px]">{agent.provider}</span>
            </button>
          ))}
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
  onChanged,
  onDeleted,
}: {
  agent: AgentProfile;
  onChanged: () => Promise<void>;
  onDeleted: () => Promise<void>;
}) {
  const [name, setName] = useState(agent.name);
  const [handle, setHandle] = useState(agent.handle);
  const [provider, setProvider] = useState(agent.provider);
  const [model, setModel] = useState(agent.model ?? "");
  const [instructions, setInstructions] = useState(agent.instructions);
  const [envKey, setEnvKey] = useState("");
  const [envValue, setEnvValue] = useState("");
  const [memories, setMemories] = useState<AgentMemory[]>([]);
  const [memoryText, setMemoryText] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setName(agent.name);
    setHandle(agent.handle);
    setProvider(agent.provider);
    setModel(agent.model ?? "");
    setInstructions(agent.instructions);
    void api<AgentMemory[]>(`/api/agent-profiles/${agent.id}/memories`).then(setMemories);
  }, [agent]);

  async function save() {
    await api(`/api/agent-profiles/${agent.id}`, {
      method: "PATCH",
      body: JSON.stringify({ name, handle, provider, model: model || null, instructions }),
    });
    await onChanged();
  }

  return (
    <div className="space-y-5">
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

      <section>
        <h2 className="text-sm font-medium">Memory</h2>
        <form
          className="mt-2 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void api<AgentMemory[]>(`/api/agent-profiles/${agent.id}/memories/search`, {
              method: "POST",
              body: JSON.stringify({ query }),
            }).then(setMemories);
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
            void api(`/api/agent-profiles/${agent.id}/memories`, {
              method: "POST",
              body: JSON.stringify({ text: memoryText }),
            }).then(async () => {
              setMemoryText("");
              setMemories(await api<AgentMemory[]>(`/api/agent-profiles/${agent.id}/memories`));
            });
          }}
        >
          <input value={memoryText} onChange={(event) => setMemoryText(event.target.value)} placeholder="Add a memory" className="min-w-0 flex-1 rounded border border-line bg-ink px-2 py-1 text-sm" />
          <button type="submit" className="rounded bg-signal px-2 py-1 text-sm font-medium text-ink">
            Store
          </button>
        </form>
        <ul className="mt-3 space-y-2">
          {memories.map((memory) => (
            <li key={memory.id} className="rounded border border-line px-3 py-2 text-sm">
              <div className="flex justify-between gap-2">
                <p>{memory.text}</p>
                <button type="button" className="text-xs text-deny" onClick={() => void api(`/api/memories/${memory.id}`, { method: "DELETE" }).then(async () => setMemories(await api<AgentMemory[]>(`/api/agent-profiles/${agent.id}/memories`)))}>
                  Delete
                </button>
              </div>
              {memory.score !== undefined ? <p className="mt-1 font-mono text-[10px] text-muted">score {memory.score.toFixed(3)}</p> : null}
            </li>
          ))}
        </ul>
      </section>
      {error ? <p className="text-sm text-deny">{error}</p> : null}
    </div>
  );
}
