import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  api,
  type ActiveAgentRun,
  type AgentProfile,
  type Board as BoardData,
  type Card,
  type Organization,
  type Project,
  type ProjectGroup,
  type ProjectGitIntegration,
  type UserAccount,
  type WorkflowColumn,
} from "../api";
import { BOARD_PAGE_SIZE, boardQuery, loadedColumnLimits } from "../board-query";
import { AgentAvatar } from "./AgentAvatar";
import { Dots, Icon } from "./icons";

const COLUMN_ICON: Record<string, { icon: string; color: string }> = {
  backlog: { icon: "circle", color: "#91988f" },
  muted: { icon: "circle", color: "#91988f" },
  in_progress: { icon: "progress", color: "#8eb7ff" },
  info: { icon: "progress", color: "#8eb7ff" },
  review: { icon: "review", color: "#ffb020" },
  hold: { icon: "review", color: "#ffb020" },
  done: { icon: "done", color: "#9be37a" },
  ok: { icon: "done", color: "#9be37a" },
};

export function Board({
  project,
  projects,
  groups,
  organization,
  agents,
  activeRuns,
  onOpenCard,
  onSelectProject,
  onCreateProject,
  onProject,
  onOpenCollective,
  onOpenBoardSettings,
  agentsRunning = 0,
  user,
  hosted = false,
  createBoardTick = 0,
  createCardTick = 0,
}: {
  project: Project | null;
  projects: Project[];
  groups: ProjectGroup[];
  organization: Organization | null;
  agents: AgentProfile[];
  activeRuns: ActiveAgentRun[];
  agentsRunning?: number;
  user: UserAccount;
  hosted?: boolean;
  onOpenCard: (card: Card) => void;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (name: string, repoRoot: string, groupId: string | null) => Promise<void>;
  onProject: (project: Project) => void;
  onOpenCollective: () => void;
  onOpenBoardSettings: () => void;
  createBoardTick?: number;
  createCardTick?: number;
}) {
  const [board, setBoard] = useState<BoardData | null>(null);
  const [title, setTitle] = useState("");
  const [spec, setSpec] = useState("");
  const [plan, setPlan] = useState("");
  const [cardFormOpen, setCardFormOpen] = useState(false);
  const [cardStatus, setCardStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newRepo, setNewRepo] = useState("");
  const [newGroupId, setNewGroupId] = useState("");
  const [repoRoot, setRepoRoot] = useState(project?.repoRoot ?? "");
  const [editingRepo, setEditingRepo] = useState(false);
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [columns, setColumns] = useState<WorkflowColumn[]>([]);
  const [baseBranch, setBaseBranch] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState<string | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [workflowMenuOpen, setWorkflowMenuOpen] = useState(false);
  const [moveCard, setMoveCard] = useState<Card | null>(null);
  const [dropColumn, setDropColumn] = useState<string | null>(null);
  const overflowRef = useRef<HTMLDivElement | null>(null);
  const overflowBtnRef = useRef<HTMLButtonElement | null>(null);
  const dragRef = useRef<{
    card: Card;
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    active: boolean;
    swiping: boolean;
    timer: number | null;
  } | null>(null);
  const suppressOpenRef = useRef(false);
  const filterRef = useRef(filter);
  const boardRef = useRef(board);
  filterRef.current = filter;
  boardRef.current = board;

  async function load(options?: { preserveLoaded?: boolean }) {
    if (!project) {
      setBoard(null);
      setColumns([]);
      setError(null);
      return;
    }
    const current = boardRef.current;
    const limits =
      options?.preserveLoaded && current
        ? loadedColumnLimits(current.columns)
        : undefined;
    const next = await api<BoardData>(
      `/api/projects/${project.id}/board${boardQuery({
        limit: BOARD_PAGE_SIZE,
        q: filterRef.current,
        limits,
      })}`,
    );
    setBoard(next);
    setColumns(await api<WorkflowColumn[]>(`/api/projects/${project.id}/workflow`));
    setError(null);
  }

  useEffect(() => {
    setRepoRoot(project?.repoRoot ?? "");
    setFilter("");
    filterRef.current = "";
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load the board"));
    if (!project) {
      setBaseBranch(null);
      return;
    }
    void api<ProjectGitIntegration | null>(`/api/projects/${project.id}/git`)
      .then((git) => setBaseBranch(git?.defaultBaseBranch ?? null))
      .catch(() => setBaseBranch(null));
  }, [project?.id]);

  useEffect(() => {
    if (!project) return;
    const timer = window.setTimeout(() => {
      void load().catch(() => undefined);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [filter, project?.id]);

  useEffect(() => {
    if (!project) return;
    const timer = window.setInterval(() => {
      void load({ preserveLoaded: true }).catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [project?.id]);

  useEffect(() => {
    if (createBoardTick > 0) setCreating(true);
  }, [createBoardTick]);

  useEffect(() => {
    if (createCardTick > 0) setCardFormOpen(true);
  }, [createCardTick]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOverflowOpen(false);
      setWorkflowMenuOpen(false);
      setMoveCard(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useLayoutEffect(() => {
    if (!overflowOpen) return;
    const menu = overflowRef.current;
    const button = overflowBtnRef.current;
    if (!menu || !button) return;
    const place = () => {
      const rect = button.getBoundingClientRect();
      const width = Math.min(280, window.innerWidth - 16);
      const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8);
      const top = Math.min(rect.bottom + 6, window.innerHeight - 16);
      menu.style.width = `${width}px`;
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      menu.style.maxHeight = `${Math.max(160, window.innerHeight - top - 12)}px`;
    };
    place();
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [overflowOpen, workflowMenuOpen]);

  async function createCard() {
    if (!project) return;
    const next = title.trim();
    if (!next) return;
    const created = await api<Card>("/api/cards", {
      method: "POST",
      body: JSON.stringify({ projectId: project.id, title: next, spec: spec.trim(), plan: plan.trim(), status: cardStatus ?? undefined }),
    });
    setTitle("");
    setSpec("");
    setPlan("");
    setCardFormOpen(false);
    setCardStatus(null);
    setBoard((current) => {
      if (!current) return current;
      return {
        ...current,
        columns: current.columns.map((column) => {
          if (column.id !== created.status) {
            return column;
          }
          const matches = !filter.trim() || `${created.title} ${created.body} ${created.spec} ${created.plan} ${created.externalKey ?? ""} ${created.branchName}`.toLowerCase().includes(filter.trim().toLowerCase());
          if (!matches) return column;
          return {
            ...column,
            cards: [created, ...column.cards.filter((card) => card.id !== created.id)].slice(0, Math.max(column.cards.length, BOARD_PAGE_SIZE)),
            total: column.total + 1,
            hasMore: column.total + 1 > Math.max(column.cards.length, BOARD_PAGE_SIZE) || column.hasMore,
          };
        }),
      };
    });
  }

  async function moveCardTo(card: Card, status: string) {
    if (card.status === status) {
      setMoveCard(null);
      return;
    }
    try {
      await api<Card>(`/api/cards/${card.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      await load({ preserveLoaded: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not move the card");
    } finally {
      setMoveCard(null);
      setDropColumn(null);
    }
  }

  function columnFromPoint(x: number, y: number): string | null {
    const node = document.elementFromPoint(x, y);
    const column = node instanceof Element ? node.closest("[data-column-id]") : null;
    return column?.getAttribute("data-column-id") ?? null;
  }

  function snapBoard(board: HTMLElement) {
    board.style.scrollSnapType = "";
    const columns = [...board.querySelectorAll<HTMLElement>(".col")];
    if (columns.length === 0) return;
    const left = board.scrollLeft;
    let nearest = columns[0]!;
    let best = Number.POSITIVE_INFINITY;
    for (const column of columns) {
      const dist = Math.abs(column.offsetLeft - board.offsetLeft - left);
      if (dist < best) {
        best = dist;
        nearest = column;
      }
    }
    board.scrollTo({ left: nearest.offsetLeft - board.offsetLeft, behavior: "smooth" });
  }

  function clearDrag() {
    const drag = dragRef.current;
    if (drag?.timer) window.clearTimeout(drag.timer);
    dragRef.current = null;
    setDropColumn(null);
  }

  function onCardPointerDown(card: Card, event: ReactPointerEvent<HTMLElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target;
    if (target instanceof Element && target.closest(".card-move")) return;
    if (event.pointerType === "mouse") return;
    const node = event.currentTarget;
    const pointerId = event.pointerId;
    dragRef.current = {
      card,
      pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      active: false,
      swiping: false,
      timer: window.setTimeout(() => {
        const current = dragRef.current;
        if (current?.card.id === card.id && !current.swiping) {
          current.active = true;
          node.setPointerCapture(pointerId);
        }
      }, 280),
    };
  }

  function onCardPointerMove(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const board = event.currentTarget.closest(".board");
    if (!drag.active) {
      if (!drag.swiping && Math.abs(dy) > Math.abs(dx) && Math.hypot(dx, dy) > 10) {
        clearDrag();
        return;
      }
      if (Math.abs(dx) > 10 && Math.abs(dx) >= Math.abs(dy)) {
        if (drag.timer) window.clearTimeout(drag.timer);
        drag.timer = null;
        drag.swiping = true;
        if (board instanceof HTMLElement) {
          board.style.scrollSnapType = "none";
          board.scrollLeft += drag.lastX - event.clientX;
        }
        drag.lastX = event.clientX;
        event.preventDefault();
      }
      return;
    }
    event.preventDefault();
    if (board instanceof HTMLElement) {
      const rect = board.getBoundingClientRect();
      if (event.clientX > rect.right - 48) board.scrollLeft += 18;
      else if (event.clientX < rect.left + 48) board.scrollLeft -= 18;
    }
    setDropColumn(columnFromPoint(event.clientX, event.clientY));
  }

  function onCardPointerUp(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const status = drag.active ? columnFromPoint(event.clientX, event.clientY) : null;
    const card = drag.card;
    const moved = (drag.active || drag.swiping) && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 12;
    const dragged = drag.active;
    const swiping = drag.swiping;
    const board = event.currentTarget.closest(".board");
    clearDrag();
    if (swiping && board instanceof HTMLElement) snapBoard(board);
    if (moved) {
      suppressOpenRef.current = true;
      window.setTimeout(() => {
        suppressOpenRef.current = false;
      }, 400);
      if (dragged && status) void moveCardTo(card, status);
    }
  }

  async function loadMore(columnId: string) {
    if (!project || !board) return;
    const column = board.columns.find((item) => item.id === columnId);
    if (!column?.hasMore) return;
    setLoadingMore(columnId);
    try {
      const next = await api<BoardData>(
        `/api/projects/${project.id}/board${boardQuery({
          limit: BOARD_PAGE_SIZE,
          offset: column.cards.length,
          status: columnId,
          q: filter,
        })}`,
      );
      const page = next.columns.find((item) => item.id === columnId);
      if (!page) return;
      setBoard((current) => {
        if (!current) return current;
        return {
          ...current,
          columns: current.columns.map((item) => {
            if (item.id !== columnId) return { ...item, total: next.columns.find((column) => column.id === item.id)?.total ?? item.total };
            const seen = new Set(item.cards.map((card) => card.id));
            const cards = [...item.cards, ...page.cards.filter((card) => !seen.has(card.id))];
            return { ...item, cards, total: page.total, hasMore: page.hasMore };
          }),
        };
      });
    } finally {
      setLoadingMore(null);
    }
  }

  const cards = useMemo(() => board?.columns.flatMap((column) => column.cards) ?? [], [board]);
  const totalCards = useMemo(() => board?.columns.reduce((sum, column) => sum + (column.total ?? column.cards.length), 0) ?? 0, [board]);
  const featuredId = cards.find((card) => card.liveHandle)?.id ?? cards.find((card) => card.status === "in_progress")?.id ?? null;
  const visibleColumns = board?.columns ?? [];
  const liveRuns = activeRuns.slice(0, 3);
  const projectGroup = project?.groupId ? groups.find((item) => item.id === project.groupId) : undefined;

  return (
    <section className="main" style={{ height: "100%" }}>
      <header className="boardhead">
        <div className="crumbs">
          <span>{organization?.name ?? "Workspace"}</span>
          <Icon name="chevron" />
          <span>Projects</span>
          <Icon name="chevron" />
          {projectGroup ? (
            <>
              <span>{projectGroup.name}</span>
              <Icon name="chevron" />
            </>
          ) : null}
          <span style={{ color: "#d5d6cc" }}>{project?.name ?? "No project"}</span>
        </div>
        <div className="headrow">
          <div className="projecttitle">
            <h1>{project?.name ?? "No board selected"}</h1>
            {project?.repoRoot ? (
              <button type="button" className="pill repo" onClick={() => setEditingRepo((value) => !value)} title={project.repoRoot}>
                <Icon name="folder" />
                {shortPath(project.repoRoot)}
              </button>
            ) : project ? (
              <button type="button" className="pill repo" onClick={() => setEditingRepo(true)}>
                <Icon name="folder" />
                Set your folder on this computer
              </button>
            ) : null}
            {baseBranch ? (
              <span className="pill" style={{ color: "#91988f" }}>
                <Icon name="branch" />
                {baseBranch}
              </span>
            ) : null}
          </div>
          <div className="actions board-actions-desktop">
            <div className="stack" style={{ marginRight: 7 }}>
              <AgentAvatar name={user.displayName} size={23} human />
              {agents.slice(0, 4).map((agent) => (
                <AgentAvatar key={agent.id} name={agent.name} avatarUrl={agent.avatarUrl} handle={agent.handle} size={23} />
              ))}
            </div>
            <button type="button" className="btn" onClick={() => setFilterOpen((value) => !value)}>
              <Icon name="filter" />
              Filter
            </button>
            {project ? (
              <button type="button" className="btn" onClick={() => setWorkflowOpen((value) => !value)}>
                <Icon name="workflow" />
                Workflow
                <Icon name="down" size={11} style={{ color: "#91988f" }} />
              </button>
            ) : null}
            {project ? (
              <button type="button" className="btn" onClick={onOpenBoardSettings}>
                <Icon name="settings" />
                Board settings
              </button>
            ) : null}
            {project?.issueTracker === "jira" ? (
              <button
                type="button"
                className="btn"
                disabled={syncing}
                onClick={() => {
                  if (!project) return;
                  setSyncing(true);
                  void api(`/api/projects/${project.id}/sync`, { method: "POST" })
                    .then(() => load())
                    .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not sync Jira"))
                    .finally(() => setSyncing(false));
                }}
              >
                {syncing ? "Syncing" : "Sync Now"}
              </button>
            ) : null}
            <button type="button" className="btn" onClick={() => setCreating((value) => !value)}>
              New board
            </button>
            {project ? (
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  setCardStatus(null);
                  setCardFormOpen(true);
                }}
              >
                <Icon name="plus" />
                New Card
              </button>
            ) : null}
          </div>
          <div className="actions board-actions-mobile">
            <button type="button" className="btn" onClick={() => setFilterOpen((value) => !value)}>
              <Icon name="filter" />
              Filter
            </button>
            <div className="overflow-wrap">
              <button
                ref={overflowBtnRef}
                type="button"
                className="btn icon-only"
                aria-label="More board actions"
                aria-expanded={overflowOpen}
                aria-haspopup="menu"
                onClick={() => {
                  setOverflowOpen((value) => !value);
                  setWorkflowMenuOpen(false);
                }}
              >
                <Icon name="more" />
              </button>
              {overflowOpen ? (
                <>
                  <button type="button" className="overflow-dismiss" aria-label="Close board actions" onClick={() => setOverflowOpen(false)} />
                  <div ref={overflowRef} className="overflow-menu" role="menu" aria-label="Board actions">
                    {project ? (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          aria-expanded={workflowMenuOpen}
                          onClick={() => setWorkflowMenuOpen((value) => !value)}
                        >
                          <Icon name="workflow" />
                          Workflow
                          <Icon name="down" size={11} />
                        </button>
                        {workflowMenuOpen ? (
                          <div className="overflow-nested" role="menu" aria-label="Workflow">
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setWorkflowOpen(true);
                                setOverflowOpen(false);
                                setWorkflowMenuOpen(false);
                              }}
                            >
                              Edit workflow
                            </button>
                          </div>
                        ) : null}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOverflowOpen(false);
                            onOpenBoardSettings();
                          }}
                        >
                          <Icon name="settings" />
                          Board settings
                        </button>
                      </>
                    ) : null}
                    {project?.issueTracker === "jira" ? (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={syncing}
                        onClick={() => {
                          if (!project) return;
                          setOverflowOpen(false);
                          setSyncing(true);
                          void api(`/api/projects/${project.id}/sync`, { method: "POST" })
                            .then(() => load())
                            .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not sync Jira"))
                            .finally(() => setSyncing(false));
                        }}
                      >
                        {syncing ? "Syncing" : "Sync Now"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCreating(true);
                        setOverflowOpen(false);
                      }}
                    >
                      New board
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOverflowOpen(false);
                        onOpenCollective();
                      }}
                    >
                      <Icon name="layers" />
                      Collective Consciousness
                    </button>
                  </div>
                </>
              ) : null}
            </div>
            {project ? (
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  setCardStatus(null);
                  setCardFormOpen(true);
                }}
              >
                <Icon name="plus" />
                New Card
              </button>
            ) : null}
          </div>
        </div>
      </header>
      {agentsRunning > 0 ? (
        <div className="live">
          <div className="livecount">
            <i className="pulse" />
            {agentsRunning} {agentsRunning === 1 ? "agent" : "agents"} running
          </div>
          <div className="vsep" />
          {liveRuns.map((run) => (
            <div key={run.id} className="liveitem">
              <AgentAvatar name={run.name} handle={run.handle} size={19} />
              <span>
                <b>@{run.handle}</b> working
              </span>
            </div>
          ))}
          <div style={{ marginLeft: "auto" }} className="liveitem muted">
            <Icon name="shield" size={14} style={{ color: "#9be37a" }} />
            Guardrails active
          </div>
        </div>
      ) : null}
      {filterOpen ? (
        <div style={{ padding: "8px 20px", borderBottom: "1px solid var(--line)" }}>
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter cards"
            aria-label="Filter cards"
            style={{ width: "100%", border: "1px solid var(--line)", background: "#11161a", borderRadius: 6, padding: "6px 8px" }}
          />
        </div>
      ) : null}
      {creating ? (
        <form
          style={{ display: "flex", gap: 8, padding: "10px 20px", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}
          onSubmit={(event) => {
            event.preventDefault();
            void onCreateProject(newName, newRepo, newGroupId || null)
              .then(() => {
                setNewName("");
                setNewRepo("");
                setNewGroupId("");
                setCreating(false);
              })
              .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not create the board"));
          }}
        >
          <input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="Board name" aria-label="Board name" style={fieldStyle} />
          {hosted ? null : (
            <input value={newRepo} onChange={(event) => setNewRepo(event.target.value)} placeholder="Your folder on this computer" aria-label="Your folder on this computer" style={{ ...fieldStyle, flex: 1 }} />
          )}
          {groups.length > 0 ? (
            <select
              value={newGroupId}
              onChange={(event) => setNewGroupId(event.target.value)}
              aria-label="Project group"
              style={fieldStyle}
            >
              <option value="">Ungrouped</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
          ) : null}
          <button type="submit" className="btn primary">
            Create board
          </button>
        </form>
      ) : null}
      {editingRepo && project ? (
        <form
          style={{ display: "flex", gap: 8, padding: "10px 20px", borderBottom: "1px solid var(--line)" }}
          onSubmit={(event) => {
            event.preventDefault();
            void api<Project>(`/api/projects/${project.id}`, {
              method: "PATCH",
              body: JSON.stringify({ repoRoot: repoRoot.trim() || null }),
            })
              .then((next) => {
                onProject(next);
                setEditingRepo(false);
              })
              .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save your folder on this computer"));
          }}
        >
          <input value={repoRoot} onChange={(event) => setRepoRoot(event.target.value)} placeholder="Your folder on this computer" aria-label="Your folder on this computer" style={{ ...fieldStyle, flex: 1 }} />
          <button type="submit" className="btn">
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
        <div className="overlay">
          <form
            className="palette"
            style={{ padding: 16 }}
            onSubmit={(event) => {
              event.preventDefault();
              void createCard().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not create the card"));
            }}
          >
            <div className="section" style={{ margin: 0 }}>
              New card
            </div>
            <h2 style={{ margin: "6px 0 12px", fontSize: 18 }}>Add a card</h2>
            <label className="muted" style={{ display: "block", fontSize: 12 }}>
              Title
              <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="New card title" aria-label="New card title" autoFocus style={{ ...fieldStyle, width: "100%", marginTop: 4 }} />
            </label>
            <label className="muted" style={{ display: "block", fontSize: 12, marginTop: 10 }}>
              Spec
              <textarea value={spec} onChange={(event) => setSpec(event.target.value)} placeholder="What should this card accomplish?" aria-label="New card spec" rows={4} style={{ ...fieldStyle, width: "100%", marginTop: 4 }} />
            </label>
            <label className="muted" style={{ display: "block", fontSize: 12, marginTop: 10 }}>
              Plan
              <textarea value={plan} onChange={(event) => setPlan(event.target.value)} placeholder="How will the work be done?" aria-label="New card plan" rows={4} style={{ ...fieldStyle, width: "100%", marginTop: 4 }} />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setCardFormOpen(false);
                  setTitle("");
                  setSpec("");
                  setPlan("");
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn primary">
                Create card
              </button>
            </div>
          </form>
        </div>
      ) : null}
      {moveCard ? (
        <div className="overlay" onClick={() => setMoveCard(null)}>
          <div className="palette" role="dialog" aria-label={`Move ${moveCard.title}`} onClick={(event) => event.stopPropagation()}>
            <p className="muted" style={{ padding: "12px 14px 6px" }}>
              Move card
            </p>
            {visibleColumns.map((column) => (
              <button
                key={column.id}
                type="button"
                className={moveCard.status === column.id ? "active" : ""}
                onClick={() => void moveCardTo(moveCard, column.id)}
              >
                {column.title}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {error ? <p className="px-5 py-2 text-sm text-deny">{error}</p> : null}
      {!project ? <p className="px-5 py-4 text-sm text-muted">No board in this workspace yet. Create one to get started.</p> : null}
      {projects.length > 1 ? (
        <div style={{ display: "none" }}>
          <select value={project?.id ?? ""} onChange={(event) => onSelectProject(event.target.value)} aria-label="Board">
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="board" style={{ gridTemplateColumns: `repeat(${Math.max(visibleColumns.length, 1)}, minmax(0, 1fr))` }}>
        {visibleColumns.map((column) => {
          const accent = COLUMN_ICON[column.color ?? column.id] ?? { icon: "circle", color: "#91988f" };
          return (
            <div key={column.id} className={`col ${dropColumn === column.id ? "drop-target" : ""}`} data-column-id={column.id}>
              <div className="colhead">
                <Icon name={accent.icon} style={{ color: accent.color }} />
                <h2>{column.title}</h2>
                <span className="colcount">{column.total ?? column.cards.length}</span>
                <button
                  type="button"
                  className="plus"
                  aria-label={`Add card to ${column.title}`}
                  onClick={() => {
                    setCardStatus(column.id);
                    setCardFormOpen(true);
                  }}
                >
                  <Icon name="plus" />
                </button>
              </div>
              <div className="cards">
                {column.cards.length === 0 ? <p className="muted" style={{ padding: "8px 4px", fontSize: 12 }}>Empty</p> : null}
                {column.cards.map((card) => (
                  <BoardCard
                    key={card.id}
                    card={card}
                    featured={card.id === featuredId}
                    columnTitle={column.title}
                    onOpen={() => {
                      if (suppressOpenRef.current) {
                        suppressOpenRef.current = false;
                        return;
                      }
                      onOpenCard(card);
                    }}
                    onMove={() => setMoveCard(card)}
                    onPointerDown={(event) => onCardPointerDown(card, event)}
                    onPointerMove={onCardPointerMove}
                    onPointerUp={onCardPointerUp}
                    onPointerCancel={(event) => {
                      const board = event.currentTarget.closest(".board");
                      const swiping = Boolean(dragRef.current?.swiping);
                      clearDrag();
                      if (swiping && board instanceof HTMLElement) snapBoard(board);
                    }}
                  />
                ))}
                {column.hasMore ? (
                  <button type="button" className="btn load-more" disabled={loadingMore === column.id} onClick={() => void loadMore(column.id)}>
                    {loadingMore === column.id ? "Loading" : "Load more"}
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <footer className="footer">
        <span className="footer-brand">
          <i className="diamond" style={{ width: 6, height: 6 }} />
          Viocode
        </span>
        <span>
          {totalCards} {totalCards === 1 ? "card" : "cards"}
        </span>
        <span className="footer-extra">
          <i className="dot" style={{ width: 5, height: 5 }} />
          All changes synced
        </span>
        <button type="button" className="footer-extra" style={{ marginLeft: "auto" }} onClick={onOpenCollective}>
          <Icon name="layers" />
          Collective Consciousness
        </button>
        <span className="footer-extra">
          {agents.length} {agents.length === 1 ? "agent" : "agents"} · 1 human
        </span>
      </footer>
    </section>
  );
}

function BoardCard({
  card,
  featured,
  columnTitle,
  onOpen,
  onMove,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}: {
  card: Card;
  featured: boolean;
  columnTitle: string;
  onOpen: () => void;
  onMove: () => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
}) {
  const key = card.externalKey ?? shortCardKey(card.id);
  const description = card.body.trim() || card.spec.trim();
  const status = cardStatusChip(card, columnTitle);
  return (
    <div
      className="card-wrap"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
    <button type="button" className={`card ${featured ? "featured" : ""}`} onClick={onOpen}>
      <div>
        <div className="cardtop">
          <span className="cardid">{key}</span>
          <div className="tags">
            {card.spec.trim() ? <span className="tag feature">Spec</span> : null}
            {card.plan.trim() ? <span className="tag infra">Plan</span> : null}
          </div>
        </div>
        <h3>{card.title}</h3>
        {description ? <div className="desc">{description}</div> : null}
      </div>
      <div>
        <div className="cardmid">
          <span className="branch">
            <Icon name="branch" />
            {shortBranch(card.branchName)}
          </span>
          <span className={`status ${status.cls}`}>
            {status.dots ? <Dots /> : <Icon name={status.icon} />}
            {status.label}
          </span>
        </div>
        <div className="cardfoot">
          <div className="assignee">
            <span className="stack">
              {(card.agents ?? []).slice(0, 3).map((agent) => (
                <AgentAvatar key={agent.id} name={agent.name} avatarUrl={agent.avatarUrl} handle={agent.handle} role={agent.role} size={23} />
              ))}
            </span>
            {card.agents?.[0] ? <span>@{card.agents[0].handle}</span> : null}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {card.additions != null || card.deletions != null ? (
              <span className="diffstat">
                <span className="add">+{card.additions ?? 0}</span>
                <span className="del">-{card.deletions ?? 0}</span>
              </span>
            ) : null}
            {card.messageCount ? (
              <span className="comments">
                <Icon name="rooms" />
                {card.messageCount}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </button>
    <button type="button" className="card-move" onClick={onMove}>
      Move
    </button>
    </div>
  );
}

function cardStatusChip(card: Card, columnTitle: string): { label: string; cls: string; icon: string; dots?: boolean } {
  if (card.liveHandle) return { label: "Streaming…", cls: "s-live", icon: "progress", dots: true };
  if (card.pullRequestStatus === "merged") return { label: "Merged", cls: "s-ok", icon: "merge" };
  if (card.reviewReady) return { label: "Awaiting PR approval", cls: "s-hold", icon: "clock" };
  if (card.status === "done") return { label: columnTitle, cls: "s-ok", icon: "check" };
  if (card.spec.trim()) return { label: "Spec ready", cls: "s-info", icon: "check" };
  return { label: columnTitle, cls: "s-muted", icon: "clock" };
}

function shortCardKey(id: string): string {
  return id.replace(/^crd_/, "").slice(-6).toUpperCase();
}

function shortBranch(branch: string): string {
  return branch.length > 28 ? `${branch.slice(0, 25)}…` : branch;
}

function shortPath(value: string): string {
  return value.replace(/^\/home\/[^/]+/, "~").replace(/^\/Users\/[^/]+/, "~");
}

const fieldStyle = { border: "1px solid var(--line)", background: "#11161a", borderRadius: 6, padding: "6px 8px" } as const;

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
    <div style={{ borderBottom: "1px solid var(--line)", padding: "12px 20px" }}>
      <div className="section" style={{ marginTop: 0 }}>
        Workflow
      </div>
      <ul style={{ display: "grid", gap: 8 }}>
        {draft.map((column, index) => (
          <li key={column.id} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <input
              value={column.label}
              onChange={(event) => setDraft((rows) => rows.map((row) => (row.id === column.id ? { ...row, label: event.target.value } : row)))}
              style={fieldStyle}
              aria-label={`${column.key} label`}
            />
            <span className="mono muted" style={{ fontSize: 11 }}>
              {column.key}
            </span>
            <button type="button" onClick={() => move(index, -1)} className="muted" style={{ background: "none", border: 0, cursor: "pointer" }}>
              Left
            </button>
            <button type="button" onClick={() => move(index, 1)} className="muted" style={{ background: "none", border: 0, cursor: "pointer" }}>
              Right
            </button>
            <button type="button" onClick={() => setDraft((rows) => rows.filter((row) => row.id !== column.id))} className="text-deny" style={{ background: "none", border: 0, cursor: "pointer" }} disabled={draft.length <= 1}>
              Delete
            </button>
          </li>
        ))}
      </ul>
      <form
        style={{ display: "flex", gap: 8, marginTop: 8 }}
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
        <input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="New status" style={fieldStyle} />
        <button type="submit" className="btn">
          Add status
        </button>
      </form>
      <button
        type="button"
        className="btn primary"
        style={{ marginTop: 12 }}
        onClick={() =>
          void onSave(draft.map((column) => ({ id: column.id.startsWith("new_") ? undefined : column.id, key: column.key, label: column.label, color: column.color }))).catch(
            (reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save workflow"),
          )
        }
      >
        Save workflow
      </button>
      {error ? <p className="text-deny">{error}</p> : null}
    </div>
  );
}
