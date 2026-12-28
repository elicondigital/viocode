import { useEffect, useState } from "react";
import { api, type Card, type Room } from "../api";
import { ChatPane } from "./ChatPane";

export function RoomView({
  roomId,
  onBack,
  onPromoted,
}: {
  roomId: string;
  onBack: () => void;
  onPromoted: (card: Card) => void;
}) {
  const [room, setRoom] = useState<Room | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<Room>(`/api/rooms/${roomId}`)
      .then((next) => {
        if (!cancelled) setRoom(next);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load the room");
      });
    return () => {
      cancelled = true;
    };
  }, [roomId]);

  async function promote() {
    setBusy(true);
    try {
      const result = await api<{ card: Card }>(`/api/rooms/${roomId}/promote`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      onPromoted(result.card);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not turn this room into a card");
    } finally {
      setBusy(false);
    }
  }

  if (error && !room) return <p className="p-5 text-sm text-deny">{error}</p>;
  if (!room) return <p className="p-5 text-sm text-muted">Loading room.</p>;

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <button type="button" onClick={onBack} className="text-sm text-muted hover:text-paper">
          {room.kind === "dm" ? "Direct" : "Rooms"}
        </button>
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">{room.kind}</div>
          <h1 className="text-base font-semibold">{room.title}</h1>
        </div>
        {room.kind !== "card" ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void promote()}
            className="ml-auto rounded border border-signal px-3 py-1.5 text-sm text-signal disabled:opacity-50"
          >
            Turn into card
          </button>
        ) : null}
      </header>
      {error ? <p className="px-4 py-2 text-xs text-deny">{error}</p> : null}
      <ChatPane roomId={room.id} />
    </section>
  );
}
