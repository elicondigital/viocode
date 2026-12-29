import { useEffect, useState } from "react";
import { api, type AgentMemory } from "../api";

export function CollectiveView({ canManage = false }: { canManage?: boolean }) {
  const [memories, setMemories] = useState<AgentMemory[]>([]);
  const [query, setQuery] = useState("");
  const [text, setText] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function load(search?: string) {
    const path = search?.trim() ? `/api/collective-consciousness?q=${encodeURIComponent(search.trim())}` : "/api/collective-consciousness";
    setMemories(await api<AgentMemory[]>(path));
  }

  useEffect(() => {
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load collective consciousness"));
  }, []);

  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden">
      <header className="pagehead">
        <div className="crumbs">Workspace</div>
        <h1>Collective Consciousness</h1>
        <p className="mt-1 text-sm text-muted">Shared memories every agent in this workspace can retrieve.</p>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
        {error ? <p className="text-sm text-deny">{error}</p> : null}
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void load(query.trim() ? query : undefined).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Search failed"));
          }}
        >
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search shared memories"
            className="min-w-0 flex-1 rounded border border-line bg-ink px-2 py-1.5 text-sm"
          />
          <button type="submit" className="rounded border border-line px-3 py-1.5 text-sm">
            Search
          </button>
          <button
            type="button"
            className="rounded border border-line px-3 py-1.5 text-sm"
            onClick={() => {
              setQuery("");
              void load();
            }}
          >
            Clear
          </button>
        </form>
        {canManage ? (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void api("/api/collective-consciousness", { method: "POST", body: JSON.stringify({ text }) })
              .then(async () => {
                setText("");
                await load();
              })
              .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save"));
          }}
        >
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Add a shared memory"
            className="min-w-0 flex-1 rounded border border-line bg-ink px-2 py-1.5 text-sm"
          />
          <button type="submit" className="rounded bg-signal px-3 py-1.5 text-sm font-medium text-ink">
            Add
          </button>
        </form>
        ) : (
          <p className="text-xs text-muted">Members can read shared memories. Admins add, edit, and delete them.</p>
        )}
        <ul className="space-y-2">
          {memories.map((memory) => (
            <li key={memory.id} className="rounded border border-line px-3 py-2 text-sm">
              {editingId === memory.id ? (
                <form
                  className="flex gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void api(`/api/collective-consciousness/${memory.id}`, {
                      method: "PATCH",
                      body: JSON.stringify({ text: editText }),
                    }).then(async () => {
                      setEditingId(null);
                      await load(query);
                    });
                  }}
                >
                  <input
                    value={editText}
                    onChange={(event) => setEditText(event.target.value)}
                    className="min-w-0 flex-1 rounded border border-line bg-ink px-2 py-1 text-sm"
                  />
                  <button type="submit" className="text-xs text-signal">
                    Save
                  </button>
                </form>
              ) : (
                <div className="flex justify-between gap-2">
                  <div>
                    <p>{memory.text}</p>
                    <p className="mt-1 font-mono text-[10px] text-muted">
                      {memory.contributorName ? `Contributed by ${memory.contributorName}` : "Contributor unknown"}
                      {memory.score !== undefined ? ` · score ${memory.score.toFixed(3)}` : ""}
                    </p>
                  </div>
                  {canManage ? (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="text-xs text-muted hover:text-paper"
                      onClick={() => {
                        setEditingId(memory.id);
                        setEditText(memory.text);
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="text-xs text-deny"
                      onClick={() =>
                        void api(`/api/collective-consciousness/${memory.id}`, { method: "DELETE" }).then(() => load(query))
                      }
                    >
                      Delete
                    </button>
                  </div>
                  ) : null}
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
