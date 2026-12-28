import { useEffect, useState } from "react";
import { api, type Board as BoardData, type Card, type Project, type WorkflowColumn } from "../api";
import { AgentAvatar, RolePill } from "./AgentAvatar";

const COLUMN_ACCENT: Record<string, string> = {
  backlog: "bg-muted",
  muted: "bg-muted",
  in_progress: "bg-info",
  info: "bg-info",
  review: "bg-hold",
  hold: "bg-hold",
  done: "bg-ok",
  ok: "bg-ok",
};

export function Board({
  project,
  projects,
  onOpenCard,
  onSelectProject,
  onCreateProject,
  onProject,
  agentsRunning = 0,
}: {
  project: Project | null;
  projects: Project[];
  agentsRunning?: number;
  onOpenCard: (card: Card) => void;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (name: string, repoRoot: string) => Promise<void>;
  onProject: (project: Project) => void;
}) {
  const [board, setBoard] = useState<BoardData | null>(null);
  const [title, setTitle] = useState("");
  const [spec, setSpec] = useState("");
  const [plan, setPlan] = useState("");
  const [cardFormOpen, setCardFormOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newRepo, setNewRepo] = useState("");
  const [repoRoot, setRepoRoot] = useState(project?.repoRoot ?? "");
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [columns, setColumns] = useState<WorkflowColumn[]>([]);

  async function load() {
    if (!project) {
      setBoard(null);
      setColumns([]);
      setError(null);
      return;
    }
    setBoard(await api<BoardData>(`/api/projects/${project.id}/board`));
    setColumns(await api<WorkflowColumn[]>(`/api/projects/${project.id}/workflow`));
    setError(null);
  }

  useEffect(() => {
    setRepoRoot(project?.repoRoot ?? "");
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load the board"));
  }, [project?.id]);

  useEffect(() => {
    if (!project) return;
    const timer = window.setInterval(() => {
      void load().catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [project?.id]);

  async function createCard() {
    if (!project) return;
    const next = title.trim();
    if (!next) return;
    await api("/api/cards", {
      method: "POST",
      body: JSON.stringify({ projectId: project.id, title: next, spec: spec.trim(), plan: plan.trim() }),
    });
    setTitle("");
    setSpec("");
    setPlan("");
    setCardFormOpen(false);
    await load();
  }

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <div className="flex items-center gap-2">
            <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">Boards</div>
            {agentsRunning > 0 ? (
              <span className="rounded-full border border-signal/30 bg-signal/10 px-2 py-0.5 font-mono text-[10px] text-signal">
                {agentsRunning} agents running
              </span>
            ) : null}
          </div>
          <h1 className="text-xl font-semibold tracking-tight">{project?.name ?? "No board selected"}</h1>
          {project?.description ? <p className="mt-1 max-w-xl text-sm text-muted">{project.description}</p> : null}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <select
            value={project?.id ?? ""}
            onChange={(event) => onSelectProject(event.target.value)}
            aria-label="Board"
            className="rounded-md border border-line bg-panel px-3 py-2 text-sm"
          >
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => setCreating((value) => !value)} className="rounded-md border border-line px-3 py-2 text-sm hover:border-muted">
            New board
          </button>
          {project ? (
            <button type="button" onClick={() => setWorkflowOpen((value) => !value)} className="rounded-md border border-line px-3 py-2 text-sm hover:border-muted">
              Workflow
            </button>
          ) : null}
          {project?.issueTracker === "jira" ? (
            <button
              type="button"
              disabled={syncing}
              onClick={() => {
                if (!project) return;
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
          {project ? (
            <button
              type="button"
              onClick={() => setCardFormOpen(true)}
              className="rounded-md bg-signal px-3 py-2 text-sm font-medium text-ink"
            >
              Add card
            </button>
          ) : null}
        </div>
      </header>
      {creating ? (
        <form
          className="flex flex-wrap gap-2 border-b border-line px-5 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            void onCreateProject(newName, newRepo)
              .then(() => {
                setNewName("");
                setNewRepo("");
                setCreating(false);
              })
              .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not create the board"));
          }}
        >
          <input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="Board name" aria-label="Board name" className="rounded border border-line bg-panel px-3 py-2 text-sm" />
          <input value={newRepo} onChange={(event) => setNewRepo(event.target.value)} placeholder="Working directory" aria-label="Board working directory" className="min-w-0 flex-1 rounded border border-line bg-panel px-3 py-2 text-sm" />
          <button type="submit" className="rounded bg-signal px-3 py-2 text-sm font-medium text-ink">
            Create board
          </button>
        </form>
      ) : null}
      {project ? (
        <form
          className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            void api<Project>(`/api/projects/${project.id}`, {
              method: "PATCH",
              body: JSON.stringify({ repoRoot: repoRoot.trim() || null }),
            })
              .then(onProject)
              .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not update the working directory"));
          }}
        >
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">Working directory</span>
          <input
            value={repoRoot}
            onChange={(event) => setRepoRoot(event.target.value)}
            placeholder="Project repository path"
            aria-label="Project working directory"
            className="min-w-0 flex-1 rounded border border-line bg-panel px-3 py-1.5 text-sm"
          />
          <button type="submit" className="rounded border border-line px-3 py-1.5 text-sm">
            Save
          </button>
        </form>
      ) : null}
      {workflowOpen && project ? (
        <WorkflowEditor
          columns={columns}
          onSave={async (next) => {
            const saved = await api<WorkflowColumn[]>(`/api/projects/${project.id}/workflow`, {
              method: "PUT",
              body: JSON.stringify({ columns: next }),
            });
            setColumns(saved);
            await load();
            setWorkflowOpen(false);
          }}
        />
      ) : null}
      {cardFormOpen && project ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink/70 p-4">
          <form
            className="w-full max-w-lg rounded-xl border border-line bg-panel p-4 shadow-2xl"
            onSubmit={(event) => {
              event.preventDefault();
              void createCard().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not create the card"));
            }}
          >
            <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">New card</div>
            <h2 className="mt-1 text-lg font-semibold">Add a card</h2>
            <label className="mt-3 block text-xs text-muted">
              Title
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="New card title"
                aria-label="New card title"
                autoFocus
                className="mt-1 w-full rounded-md border border-line bg-ink px-3 py-2 text-sm text-paper"
              />
            </label>
            <label className="mt-3 block text-xs text-muted">
              Spec <span className="text-muted">(optional)</span>
              <textarea
                value={spec}
                onChange={(event) => setSpec(event.target.value)}
                placeholder="What should this card accomplish?"
                aria-label="New card spec"
                rows={4}
                className="mt-1 w-full rounded-md border border-line bg-ink px-3 py-2 font-mono text-xs text-paper"
              />
            </label>
            <label className="mt-3 block text-xs text-muted">
              Plan <span className="text-muted">(optional)</span>
              <textarea
                value={plan}
                onChange={(event) => setPlan(event.target.value)}
                placeholder="How will the work be done?"
                aria-label="New card plan"
                rows={4}
                className="mt-1 w-full rounded-md border border-line bg-ink px-3 py-2 font-mono text-xs text-paper"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-md border border-line px-3 py-2 text-sm"
                onClick={() => {
                  setCardFormOpen(false);
                  setTitle("");
                  setSpec("");
                  setPlan("");
                }}
              >
                Cancel
              </button>
              <button type="submit" className="rounded-md bg-signal px-3 py-2 text-sm font-medium text-ink">
                Create card
              </button>
            </div>
          </form>
        </div>
      ) : null}
      {error ? <p className="px-5 py-2 text-sm text-deny">{error}</p> : null}
      {!project ? <p className="px-5 py-4 text-sm text-muted">No board in this workspace yet. Create one to get started.</p> : null}
      <div className="flex min-h-0 flex-1 gap-3 overflow-auto p-4">
        {(board?.columns ?? []).map((column) => (
          <div key={column.id} className="flex w-72 shrink-0 flex-col rounded-xl border border-line bg-panel/70">
            <div className="flex items-center gap-2 border-b border-line px-3 py-2">
              <span className={`h-2 w-2 rounded-full ${COLUMN_ACCENT[column.color ?? column.id] ?? "bg-muted"}`} />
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
                  className="rounded-lg border border-line bg-ink px-3 py-2.5 text-left transition-colors hover:border-muted hover:bg-panel"
                >
                  <div className="text-sm leading-snug">{card.title}</div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {card.spec?.trim() ? (
                      <span className="rounded-full border border-signal/30 bg-signal/10 px-1.5 py-0.5 font-mono text-[10px] text-signal">Spec</span>
                    ) : null}
                    {card.plan?.trim() ? (
                      <span className="rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 font-mono text-[10px] text-info">Plan</span>
                    ) : null}
                    {card.externalKey ? (
                      <span className="rounded-full border border-line px-1.5 py-0.5 font-mono text-[10px] text-muted">{card.externalKey}</span>
                    ) : null}
                    <span className="rounded-full border border-line bg-panel px-1.5 py-0.5 font-mono text-[10px] text-muted">{card.branchName}</span>
                    {(card.agents ?? []).map((agent) => (
                      <span key={agent.id} className="inline-flex items-center gap-1 rounded-full border border-line bg-panel px-1 py-0.5">
                        <AgentAvatar name={agent.name} avatarUrl={agent.avatarUrl} size={16} />
                        <span className="font-mono text-[10px] text-muted">@{agent.handle}</span>
                        <RolePill role={agent.role} />
                      </span>
                    ))}
                  </div>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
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
    <div className="border-b border-line px-5 py-3">
      <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">Workflow</div>
      <ul className="mt-2 space-y-2">
        {draft.map((column, index) => (
          <li key={column.id} className="flex flex-wrap items-center gap-2">
            <input
              value={column.label}
              onChange={(event) => setDraft((rows) => rows.map((row) => (row.id === column.id ? { ...row, label: event.target.value } : row)))}
              className="rounded border border-line bg-ink px-2 py-1 text-sm"
              aria-label={`${column.key} label`}
            />
            <span className="font-mono text-[11px] text-muted">{column.key}</span>
            <button type="button" onClick={() => move(index, -1)} className="text-xs text-muted">
              Left
            </button>
            <button type="button" onClick={() => move(index, 1)} className="text-xs text-muted">
              Right
            </button>
            <button
              type="button"
              onClick={() => setDraft((rows) => rows.filter((row) => row.id !== column.id))}
              className="text-xs text-deny"
              disabled={draft.length <= 1}
            >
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
          setDraft((rows) => [
            ...rows,
            { id: `new_${key}`, projectId: rows[0]?.projectId ?? "", key: key || "column", label: nextLabel, position: rows.length, color: null, createdAt: "" },
          ]);
          setLabel("");
        }}
      >
        <input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="New status" className="rounded border border-line bg-ink px-2 py-1 text-sm" />
        <button type="submit" className="rounded border border-line px-2 py-1 text-sm">
          Add status
        </button>
      </form>
      <button
        type="button"
        className="mt-3 rounded bg-signal px-3 py-1.5 text-sm font-medium text-ink"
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
