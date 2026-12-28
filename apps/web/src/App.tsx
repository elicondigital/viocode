import { useCallback, useEffect, useState } from "react";
import { api, type Card, type Project, type Room } from "./api";
import { AgentsView } from "./components/AgentsView";
import { Board } from "./components/Board";
import { CardRoom } from "./components/CardRoom";
import { RoomView } from "./components/RoomView";
import { SettingsView } from "./components/SettingsView";
import { Sidebar, type Selection } from "./components/Sidebar";

export function App() {
  const [project, setProject] = useState<Project | null>(null);
  const [channels, setChannels] = useState<Room[]>([]);
  const [dms, setDms] = useState<Room[]>([]);
  const [selection, setSelection] = useState<Selection>({ type: "board" });
  const [error, setError] = useState<string | null>(null);

  const refreshRooms = useCallback(async (projectId: string) => {
    const [nextChannels, nextDms] = await Promise.all([
      api<Room[]>(`/api/rooms?projectId=${projectId}&kind=channel`),
      api<Room[]>(`/api/rooms?projectId=${projectId}&kind=dm`),
    ]);
    setChannels(nextChannels);
    setDms(nextDms);
  }, []);

  useEffect(() => {
    api<Project[]>("/api/projects")
      .then(async (projects) => {
        const first = projects[0];
        if (!first) {
          setError("No project yet. Create one with POST /api/projects.");
          return;
        }
        setProject(first);
        await refreshRooms(first.id);
      })
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : "API is not reachable. Start it with npm run dev.");
      });
  }, [refreshRooms]);

  async function createRoom(kind: "channel" | "dm", title: string) {
    if (!project) return;
    const room = await api<Room>("/api/rooms", {
      method: "POST",
      body: JSON.stringify({ projectId: project.id, kind, title }),
    });
    await refreshRooms(project.id);
    setSelection({ type: "room", roomId: room.id, kind });
  }

  return (
    <div className="grid h-full min-w-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] bg-ink text-paper md:grid-cols-[240px_minmax(0,1fr)] md:grid-rows-1">
      <Sidebar
        project={project}
        channels={channels}
        dms={dms}
        selection={selection}
        onSelect={setSelection}
        onCreateRoom={createRoom}
      />
      <main className="flex min-h-0 min-w-0 flex-col overflow-hidden">
        {error && !project ? <p className="p-6 text-sm text-deny">{error}</p> : null}
        {project && selection.type === "board" ? (
          <Board project={project} onOpenCard={(card) => setSelection({ type: "card", cardId: card.id })} />
        ) : null}
        {selection.type === "card" ? (
          <CardRoom cardId={selection.cardId} onBack={() => setSelection({ type: "board" })} />
        ) : null}
        {project && selection.type === "room" ? (
          <RoomView
            roomId={selection.roomId}
            onBack={() => setSelection({ type: "board" })}
            onPromoted={(card: Card) => {
              void refreshRooms(project.id);
              setSelection({ type: "card", cardId: card.id });
            }}
          />
        ) : null}
        {selection.type === "agents" ? <AgentsView /> : null}
        {project && selection.type === "settings" ? <SettingsView project={project} onProject={setProject} /> : null}
      </main>
    </div>
  );
}
