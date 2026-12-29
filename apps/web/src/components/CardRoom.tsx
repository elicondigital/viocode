import { useEffect, useState } from "react";
import { api, type Card, type Project, type Room, type WorkflowColumn } from "../api";
import { CardDetailsPanel } from "./CardDetailsPanel";
import { ChatPane } from "./ChatPane";
import { Icon } from "./icons";
import { ReviewPanel } from "./ReviewPanel";

export function CardRoom({
  cardId,
  project,
  onBack,
  onDeleted,
  onOpenCard,
}: {
  cardId: string;
  project: Project | null;
  onBack: () => void;
  onDeleted: () => void;
  onOpenCard?: (cardId: string) => void;
}) {
  const [card, setCard] = useState<Card | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [columns, setColumns] = useState<WorkflowColumn[]>([]);
  const [workingDir, setWorkingDir] = useState("");
  const [editingDir, setEditingDir] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reviewToken, setReviewToken] = useState(0);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  async function loadCard() {
    const next = await api<Card>(`/api/cards/${cardId}`);
    setCard(next);
    return next;
  }

  useEffect(() => {
    let cancelled = false;
    api<Card>(`/api/cards/${cardId}`)
      .then(async (next) => {
        if (cancelled) return;
        setCard(next);
        const [nextRoom, workflow] = await Promise.all([
          api<Room>(`/api/rooms/${next.roomId}`),
          api<WorkflowColumn[]>(`/api/projects/${next.projectId}/workflow`),
        ]);
        if (cancelled) return;
        setRoom(nextRoom);
        setWorkingDir(nextRoom.workingDir ?? "");
        setColumns(workflow);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load the card");
      });
    return () => {
      cancelled = true;
    };
  }, [cardId]);

  if (error) return <p className="p-5 text-sm text-deny">{error}</p>;
  if (!card) return <p className="p-5 text-sm text-muted">Loading card.</p>;

  const statusLabel = columns.find((column) => column.key === card.status)?.label ?? card.status;
  const badge = card.liveHandle
    ? { label: "Work in progress", cls: "s-live", icon: "progress" }
    : card.reviewReady
      ? { label: "Awaiting PR approval", cls: "s-hold", icon: "clock" }
      : { label: statusLabel, cls: "s-info", icon: "progress" };
  const dir = room?.workingDir || project?.repoRoot || card.worktreePath;

  return (
    <section className="card-room flex h-full min-h-0 min-w-0 overflow-hidden">
      <div className="room">
        <header className="roomhead">
          <div className="roomtop">
            <div className="crumbs" style={{ margin: 0 }}>
              <button type="button" onClick={onBack} style={{ background: "none", border: 0, color: "inherit", cursor: "pointer" }}>
                {project?.name ?? "Board"}
              </button>
              <Icon name="chevron" />
              <button type="button" onClick={onBack} style={{ background: "none", border: 0, color: "inherit", cursor: "pointer" }}>
                Board
              </button>
              <Icon name="chevron" />
              <span style={{ color: "#d5d6cc" }}>{card.externalKey ?? card.title}</span>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <button type="button" className="btn details review-toggle" onClick={() => setReviewOpen((value) => !value)}>
                Review
              </button>
              <button type="button" className={`btn details ${detailsOpen ? "primary" : ""}`} onClick={() => setDetailsOpen((value) => !value)}>
                <Icon name="panel" />
                Card Details
              </button>
            </div>
          </div>
          <h1>
            {card.externalKey ? `${card.externalKey}: ` : ""}
            {card.title}
          </h1>
          <div className="roommeta">
            <span className={`status ${badge.cls}`}>
              <Icon name={badge.icon} />
              {badge.label}
            </span>
            <span className="branch">
              <Icon name="branch" />
              {card.branchName}
            </span>
            <button type="button" className="pill repo" onClick={() => setEditingDir((value) => !value)}>
              <Icon name="folder" />
              {dir}
            </button>
            <button
              type="button"
              className="muted"
              style={{ background: "none", border: 0, cursor: "pointer", fontSize: 11, marginLeft: "auto" }}
              onClick={() => {
                if (!room || !window.confirm(`Delete card room "${card.title}"?`)) return;
                void api(`/api/rooms/${room.id}`, { method: "DELETE" }).then(onDeleted);
              }}
            >
              Delete
            </button>
          </div>
          {editingDir && room ? (
            <form
              style={{ display: "flex", gap: 8, marginTop: 8 }}
              onSubmit={(event) => {
                event.preventDefault();
                void api<Room>(`/api/rooms/${room.id}`, {
                  method: "PATCH",
                  body: JSON.stringify({ workingDir: workingDir.trim() || null }),
                }).then((updated) => {
                  setRoom(updated);
                  setWorkingDir(updated.workingDir ?? "");
                  setEditingDir(false);
                });
              }}
            >
              <input
                value={workingDir}
                onChange={(event) => setWorkingDir(event.target.value)}
                placeholder="Your folder on this computer"
                aria-label="Your card folder on this computer"
                style={{ border: "1px solid var(--line)", background: "#11161a", borderRadius: 4, padding: "4px 6px", flex: 1 }}
              />
              <button type="submit" className="btn" style={{ height: 27 }}>
                Save dir
              </button>
            </form>
          ) : null}
        </header>
        <ChatPane
          roomId={card.roomId}
          onActivity={() => {
            setReviewToken((value) => value + 1);
            void loadCard().catch(() => undefined);
          }}
          onCardEvent={(next) => {
            if (next.id === card.id) setCard(next);
          }}
          onOpenCard={(nextId) => {
            if (nextId === card.id) setDetailsOpen(true);
            else onOpenCard?.(nextId);
          }}
        />
      </div>
      {detailsOpen ? (
        <div className="pane-slot details-slot open">
          <button type="button" className="pane-backdrop" aria-label="Close card details" onClick={() => setDetailsOpen(false)} />
          <CardDetailsPanel card={card} columns={columns} onClose={() => setDetailsOpen(false)} onCard={setCard} />
        </div>
      ) : (
        <div className={`pane-slot review-slot ${reviewOpen ? "open" : ""}`}>
          {reviewOpen ? <button type="button" className="pane-backdrop" aria-label="Close review" onClick={() => setReviewOpen(false)} /> : null}
          {reviewOpen ? (
            <button type="button" className="btn pane-close" onClick={() => setReviewOpen(false)}>
              Close review
            </button>
          ) : null}
          <ReviewPanel cardId={card.id} refreshToken={reviewToken} />
        </div>
      )}
    </section>
  );
}
