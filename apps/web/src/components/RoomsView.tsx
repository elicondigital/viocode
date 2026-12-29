import { useMemo, useState } from "react";
import { api, type Project, type Room } from "../api";
import { roomActivityAt } from "../card-rooms";
import { Icon } from "./icons";

type RoomFilter = "all" | "channel" | "card" | "dm";

export function RoomsView({
  project,
  channels,
  cardRooms,
  dms,
  onOpenChannel,
  onOpenCard,
  onOpenDm,
  onCreateRoom,
  onNewDm,
  onCreatedCard,
}: {
  project: Project | null;
  channels: Room[];
  cardRooms: Room[];
  dms: Room[];
  onOpenChannel: (roomId: string) => void;
  onOpenCard: (cardId: string) => void;
  onOpenDm: (roomId: string) => void;
  onCreateRoom: (kind: "channel" | "dm", title: string, workingDir?: string) => Promise<void>;
  onNewDm: () => void;
  onCreatedCard: (cardId: string) => void;
}) {
  const [filter, setFilter] = useState<RoomFilter>("all");
  const [creating, setCreating] = useState<"channel" | "dm" | "card" | null>(null);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);

  const rooms = useMemo(() => {
    const rows = [
      ...channels.map((room) => ({ room, type: "channel" as const })),
      ...cardRooms.map((room) => ({ room, type: "card" as const })),
      ...dms.map((room) => ({ room, type: "dm" as const })),
    ].sort((a, b) => roomActivityAt(b.room) - roomActivityAt(a.room));
    return filter === "all" ? rows : rows.filter((row) => row.type === filter);
  }, [cardRooms, channels, dms, filter]);

  async function create() {
    const next = title.trim();
    if (!next || !project) return;
    setError(null);
    try {
      if (creating === "card") {
        const card = await api<{ id: string }>("/api/cards", {
          method: "POST",
          body: JSON.stringify({ projectId: project.id, title: next }),
        });
        setTitle("");
        setCreating(null);
        onCreatedCard(card.id);
        return;
      }
      if (creating === "channel") {
        await onCreateRoom("channel", next);
        setTitle("");
        setCreating(null);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not create the room");
    }
  }

  return (
    <section className="main" style={{ height: "100%" }}>
      <header className="pagehead">
        <div className="crumbs">
          <span>{project?.name ?? "Workspace"}</span>
          <Icon name="chevron" />
          <span style={{ color: "#d5d6cc" }}>Rooms</span>
        </div>
        <div className="headrow">
          <h1>Rooms</h1>
          <div className="actions">
            <button type="button" className="btn" onClick={() => setCreating("channel")}>
              <Icon name="plus" />
              Channel
            </button>
            <button type="button" className="btn" onClick={onNewDm}>
              <Icon name="plus" />
              Direct message
            </button>
            <button type="button" className="btn primary" onClick={() => setCreating("card")}>
              <Icon name="plus" />
              Card room
            </button>
          </div>
        </div>
      </header>
      <div className="rooms-toolbar">
        {(["all", "channel", "card", "dm"] as const).map((item) => (
          <button key={item} type="button" className={`btn ${filter === item ? "primary" : ""}`} onClick={() => setFilter(item)}>
            {item === "all" ? "All" : item === "channel" ? "Channels" : item === "card" ? "Card rooms" : "Direct messages"}
          </button>
        ))}
      </div>
      {creating ? (
        <form
          className="rooms-create"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <input
            autoFocus
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={creating === "channel" ? "Channel name" : "Card room title"}
            aria-label="New room title"
          />
          <button type="submit" className="btn primary">
            Create
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setCreating(null);
              setTitle("");
            }}
          >
            Cancel
          </button>
        </form>
      ) : null}
      {error ? <p className="px-5 py-2 text-sm text-deny">{error}</p> : null}
      {!project ? <p className="px-5 py-4 muted">Select a project to see its channels and cards. Direct messages stay available.</p> : null}
      <div className="rooms-list">
        {rooms.length === 0 ? <p className="muted">No rooms in this view yet.</p> : null}
        {rooms.map(({ room, type }) => (
          <button
            key={room.id}
            type="button"
            className="rooms-row"
            onClick={() => {
              if (type === "card" && room.cardId) onOpenCard(room.cardId);
              else if (type === "dm") onOpenDm(room.id);
              else onOpenChannel(room.id);
            }}
          >
            <span className="rooms-icon">
              {type === "channel" ? <span className="hash">#</span> : type === "card" ? <Icon name="branch" /> : <Icon name="rooms" />}
            </span>
            <span className="grow">
              <span className="rooms-name">{type === "channel" ? `#${room.title.replace(/^#/, "")}` : room.dmPeerName ?? room.title}</span>
              <span className="rooms-meta">
                {type === "channel" ? "Channel" : type === "card" ? "Card room" : "Direct message"}
                {room.workingDir ? ` · ${room.workingDir}` : ""}
              </span>
            </span>
            <span className="rooms-activity">{formatActivity(room.lastActivityAt || room.updatedAt)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function formatActivity(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
