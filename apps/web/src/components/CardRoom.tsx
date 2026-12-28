import { useEffect, useState } from "react";
import { api, type Card, type Room, type WorkflowColumn } from "../api";
import { CardDetailsPanel } from "./CardDetailsPanel";
import { ChatPane } from "./ChatPane";
import { ReviewPanel } from "./ReviewPanel";

export function CardRoom({
  cardId,
  onBack,
  onDeleted,
  onOpenCard,
}: {
  cardId: string;
  onBack: () => void;
  onDeleted: () => void;
  onOpenCard?: (cardId: string) => void;
}) {
  const [card, setCard] = useState<Card | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [columns, setColumns] = useState<WorkflowColumn[]>([]);
  const [workingDir, setWorkingDir] = useState("");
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

  async function changeStatus(status: string) {
    const updated = await api<Card>(`/api/cards/${cardId}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    setCard(updated);
  }

  if (error) return <p className="p-5 text-sm text-deny">{error}</p>;
  if (!card) return <p className="p-5 text-sm text-muted">Loading card.</p>;

  return (
    <section className="flex h-full min-h-0 min-w-0 overflow-hidden">
      <div className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${detailsOpen ? "hidden md:flex" : ""} ${detailsOpen ? "" : "lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(280px,0.85fr)]"}`}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
          <button type="button" onClick={onBack} className="text-sm text-muted hover:text-paper">
            Board
          </button>
          <h1 className="min-w-0 basis-full truncate text-base font-semibold sm:basis-auto sm:flex-1">{card.title}</h1>
          <label className="ml-auto flex items-center gap-2 text-xs text-muted">
            Status
            <select
              value={card.status}
              onChange={(event) => void changeStatus(event.target.value)}
              className="max-w-[11rem] rounded border border-line bg-ink px-2 py-1 text-sm text-paper"
            >
              {(columns.length > 0 ? columns : [{ key: card.status, label: card.status }]).map((column) => (
                <option key={column.key} value={column.key}>
                  {column.label}
                </option>
              ))}
            </select>
          </label>
          <form
            className="hidden items-center gap-2 md:flex"
            onSubmit={(event) => {
              event.preventDefault();
              if (!room) return;
              void api<Room>(`/api/rooms/${room.id}`, {
                method: "PATCH",
                body: JSON.stringify({ workingDir: workingDir.trim() || null }),
              }).then((updated) => {
                setRoom(updated);
                setWorkingDir(updated.workingDir ?? "");
              });
            }}
          >
            <input
              value={workingDir}
              onChange={(event) => setWorkingDir(event.target.value)}
              placeholder="Working directory"
              aria-label="Card room working directory"
              className="w-40 rounded border border-line bg-ink px-2 py-1 text-xs"
            />
            <button type="submit" className="text-xs text-muted">
              Save dir
            </button>
          </form>
          <button
            type="button"
            className={`rounded border px-2 py-1 text-xs ${detailsOpen ? "border-signal text-signal" : "border-line text-muted hover:text-paper"}`}
            onClick={() => setDetailsOpen((value) => !value)}
          >
            Card Details
          </button>
          <button
            type="button"
            className="text-xs text-muted lg:hidden"
            onClick={() => setReviewOpen((value) => !value)}
          >
            {reviewOpen ? "Hide review" : "Review"}
          </button>
          <button
            type="button"
            className="text-xs text-deny"
            onClick={() => {
              if (!room || !window.confirm(`Delete card room "${card.title}"?`)) return;
              void api(`/api/rooms/${room.id}`, { method: "DELETE" }).then(onDeleted);
            }}
          >
            Delete room
          </button>
        </header>
        <div className="hidden flex-wrap items-center gap-2 border-b border-line px-4 py-2 md:flex">
          <span className="rounded-full border border-line bg-panel px-2 py-0.5 font-mono text-[10px] text-muted">{card.branchName}</span>
          <span className="font-mono text-[11px] break-all text-muted">{card.worktreePath}</span>
        </div>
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
      <div className={detailsOpen ? "hidden" : reviewOpen ? "block" : "hidden lg:block"}>
        <ReviewPanel cardId={card.id} refreshToken={reviewToken} />
      </div>
      </div>
      {detailsOpen ? (
        <CardDetailsPanel card={card} columns={columns} onClose={() => setDetailsOpen(false)} onCard={setCard} />
      ) : null}
    </section>
  );
}
