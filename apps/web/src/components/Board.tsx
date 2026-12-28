import { useEffect, useState } from "react";
import { api, type Board as BoardData, type Card, type Project } from "../api";

const COLUMN_ACCENT: Record<string, string> = {
  backlog: "bg-muted",
  in_progress: "bg-info",
  review: "bg-hold",
  done: "bg-ok",
};

export function Board({ project, onOpenCard }: { project: Project; onOpenCard: (card: Card) => void }) {
  const [board, setBoard] = useState<BoardData | null>(null);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  async function load() {
    setBoard(await api<BoardData>(`/api/projects/${project.id}/board`));
  }

  useEffect(() => {
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load the board"));
  }, [project.id]);

  async function createCard() {
    const next = title.trim();
    if (!next) return;
    await api("/api/cards", {
      method: "POST",
      body: JSON.stringify({ projectId: project.id, title: next }),
    });
    setTitle("");
    await load();
  }

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">Kanban</div>
          <h1 className="text-xl font-semibold tracking-tight">{project.name}</h1>
          {project.description ? <p className="mt-1 max-w-xl text-sm text-muted">{project.description}</p> : null}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
        {project.issueTracker === "jira" ? (
          <button
            type="button"
            disabled={syncing}
            onClick={() => {
              setSyncing(true);
              void api(`/api/projects/${project.id}/sync`, { method: "POST" })
                .then(() => load())
                .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not sync Jira"))
                .finally(() => setSyncing(false));
            }}
            className="rounded border border-signal px-3 py-2 text-sm text-signal disabled:opacity-50"
          >
            {syncing ? "Syncing" : "Sync Now"}
          </button>
        ) : null}
        <form
          className="flex w-full gap-2 sm:w-auto"
          onSubmit={(event) => {
            event.preventDefault();
            void createCard().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not create the card"));
          }}
        >
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="New card title"
            aria-label="New card title"
            className="min-w-0 flex-1 rounded border border-line bg-panel px-3 py-2 text-sm sm:w-64 sm:flex-none"
          />
          <button type="submit" className="rounded bg-signal px-3 py-2 text-sm font-medium text-ink">
            Add card
          </button>
        </form>
        </div>
      </header>
      {error ? <p className="px-5 py-2 text-sm text-deny">{error}</p> : null}
      <div className="flex min-h-0 flex-1 gap-3 overflow-auto p-4">
        {(board?.columns ?? []).map((column) => (
          <div key={column.id} className="flex w-72 shrink-0 flex-col rounded border border-line bg-panel/60">
            <div className="flex items-center gap-2 border-b border-line px-3 py-2">
              <span className={`h-2 w-2 rounded-full ${COLUMN_ACCENT[column.id] ?? "bg-muted"}`} />
              <h2 className="text-sm font-medium">{column.title}</h2>
              <span className="ml-auto font-mono text-[11px] text-muted">{column.cards.length}</span>
            </div>
            <div className="flex flex-col gap-2 p-2">
              {column.cards.length === 0 ? <p className="px-2 py-3 text-xs text-muted">Empty</p> : null}
              {column.cards.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => onOpenCard(card)}
                  className="rounded border border-line bg-ink px-3 py-2 text-left hover:border-muted"
                >
                  <div className="text-sm leading-snug">{card.title}</div>
                  <div className="mt-2 font-mono text-[10px] text-muted">{card.externalKey ?? card.branchName}</div>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
