import { useEffect, useState } from "react";
import { api, type Card } from "../api";
import { ChatPane } from "./ChatPane";
import { ReviewPanel } from "./ReviewPanel";

const STATUSES = [
  ["backlog", "Backlog"],
  ["in_progress", "In Progress"],
  ["review", "Review"],
  ["done", "Done"],
] as const;

export function CardRoom({ cardId, onBack }: { cardId: string; onBack: () => void }) {
  const [card, setCard] = useState<Card | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewToken, setReviewToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api<Card>(`/api/cards/${cardId}`)
      .then((next) => {
        if (!cancelled) setCard(next);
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
    <section className="flex h-full min-h-0 min-w-0 flex-col lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(280px,0.85fr)]">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
          <button type="button" onClick={onBack} className="text-sm text-muted hover:text-paper">
            Board
          </button>
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold">{card.title}</h1>
          <label className="ml-auto flex items-center gap-2 text-xs text-muted">
            Status
            <select
              value={card.status}
              onChange={(event) => void changeStatus(event.target.value)}
              className="max-w-[11rem] rounded border border-line bg-ink px-2 py-1 text-sm text-paper"
            >
              {STATUSES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </header>
        <p className="border-b border-line px-4 py-2 font-mono text-[11px] break-all text-muted">
          {card.branchName} · {card.worktreePath}
        </p>
        <ChatPane roomId={card.roomId} onActivity={() => setReviewToken((value) => value + 1)} />
      </div>
      <ReviewPanel cardId={card.id} refreshToken={reviewToken} />
    </section>
  );
}
