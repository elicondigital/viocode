import { useEffect, useState } from "react";
import { api, type Card, type Project, type Room } from "../api";
import { AgentAvatar } from "./AgentAvatar";
import { ChatPane } from "./ChatPane";

export function RoomView({
  roomId,
  project,
  onBack,
  onPromoted,
  onDeleted,
  onOpenCard,
}: {
  roomId: string;
  project: Project | null;
  onBack: () => void;
  onPromoted: (card: Card) => void;
  onDeleted: () => void;
  onOpenCard?: (cardId: string) => void;
}) {
  const [room, setRoom] = useState<Room | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [workingDir, setWorkingDir] = useState("");

  useEffect(() => {
    let cancelled = false;
    api<Room>(`/api/rooms/${roomId}`)
      .then((next) => {
        if (!cancelled) {
          setRoom(next);
          setWorkingDir(next.workingDir ?? "");
        }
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

  async function saveWorkingDir() {
    const updated = await api<Room>(`/api/rooms/${roomId}`, {
      method: "PATCH",
      body: JSON.stringify({ workingDir: workingDir.trim() || null }),
    });
    setRoom(updated);
    setWorkingDir(updated.workingDir ?? "");
  }

  async function destroy() {
    if (!room) return;
    if (!window.confirm(`Delete room "${room.dmPeerName ?? room.title}"? This removes its messages.`)) return;
    await api(`/api/rooms/${room.id}`, { method: "DELETE" });
    onDeleted();
  }

  if (error && !room) return <p className="p-5 text-sm text-deny">{error}</p>;
  if (!room) return <p className="p-5 text-sm text-muted">Loading room.</p>;

  const isDm = room.kind === "dm";
  const peerName = room.dmPeerName ?? room.title;
  const effectiveDir = room.workingDir || "Runner scratch directory";
  const composerPlaceholder = isDm
    ? room.dmPeerKind === "agent"
      ? `Message ${peerName}`
      : `Message ${peerName}`
    : "Message the room, or @mention an agent...";

  return (
    <section className="room">
      <header className="roomhead" style={{ minHeight: 0 }}>
        <div className="roomtop">
          <div className="crumbs" style={{ margin: 0 }}>
            <button type="button" onClick={onBack} style={{ background: "none", border: 0, color: "inherit", cursor: "pointer" }}>
              {isDm ? "Direct messages" : project?.name ?? "Workspace"}
            </button>
            <span>/</span>
            <span>{isDm ? "Direct" : "Rooms"}</span>
          </div>
        </div>
        <h1 style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {isDm ? (
            <AgentAvatar
              name={peerName}
              avatarUrl={room.dmPeerAvatarUrl}
              handle={room.dmPeerHandle}
              human={room.dmPeerKind === "user"}
              size={28}
            />
          ) : null}
          {room.kind === "channel" ? `#${room.title.replace(/^#/, "")}` : isDm ? peerName : room.title}
        </h1>
        <div className="roommeta">
        {isDm && room.dmPeerKind === "user" ? (
          <span className="muted">Private conversation. Agents do not run here.</span>
        ) : (
        <form
          className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void saveWorkingDir().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save working directory"));
          }}
        >
          <span className="rounded border border-line px-2 py-1 font-mono text-[11px] text-muted" title={effectiveDir}>
            {effectiveDir}
          </span>
          <input
            value={workingDir}
            onChange={(event) => setWorkingDir(event.target.value)}
            placeholder={isDm ? "Your folder on this computer" : project?.repoRoot ?? "Your folder on this computer"}
            aria-label="Your room folder on this computer"
            className="min-w-0 flex-1 rounded border border-line bg-ink px-2 py-1 text-sm"
          />
          <button type="submit" className="rounded border border-line px-2 py-1 text-xs">
            Save dir
          </button>
        </form>
        )}
        {room.kind === "channel" ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void promote()}
            className="rounded border border-signal px-3 py-1.5 text-sm text-signal disabled:opacity-50"
          >
            Turn into card
          </button>
        ) : null}
        <button type="button" onClick={() => void destroy().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not delete the room"))} className="rounded border border-deny px-3 py-1.5 text-sm text-deny">
          Delete room
        </button>
        </div>
      </header>
      {error ? <p className="px-4 py-2 text-xs text-deny">{error}</p> : null}
      <ChatPane roomId={room.id} onOpenCard={onOpenCard} placeholder={composerPlaceholder} skipProjectRoles={isDm} hideMention={isDm} />
    </section>
  );
}
