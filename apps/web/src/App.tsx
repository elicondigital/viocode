import { useCallback, useEffect, useState } from "react";
import { api, type AuthSessionInfo, type Card, type Project, type Room } from "./api";
import { AgentsView } from "./components/AgentsView";
import { Board } from "./components/Board";
import { CardRoom } from "./components/CardRoom";
import { LoginView } from "./components/LoginView";
import { RoomView } from "./components/RoomView";
import { SettingsView } from "./components/SettingsView";
import { Sidebar, type Selection } from "./components/Sidebar";

export function App() {
  const [session, setSession] = useState<AuthSessionInfo | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [needsLogin, setNeedsLogin] = useState(false);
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
    api<AuthSessionInfo>("/api/auth/me")
      .then((next) => {
        setSession(next);
        setNeedsLogin(false);
      })
      .catch(() => {
        setNeedsLogin(true);
      })
      .finally(() => setAuthReady(true));
  }, []);

  useEffect(() => {
    if (!session) return;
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
  }, [refreshRooms, session]);

  async function createRoom(kind: "channel" | "dm", title: string) {
    if (!project) return;
    const room = await api<Room>("/api/rooms", {
      method: "POST",
      body: JSON.stringify({ projectId: project.id, kind, title }),
    });
    await refreshRooms(project.id);
    setSelection({ type: "room", roomId: room.id, kind });
  }

  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    localStorage.removeItem("viocode.bearerToken");
    setSession(null);
    setProject(null);
    if (session?.authMode === "required") setNeedsLogin(true);
    else {
      const next = await api<AuthSessionInfo>("/api/auth/me");
      setSession(next);
    }
  }

  if (!authReady) return <p className="p-6 text-sm text-muted">Loading Viocode.</p>;
  if (needsLogin || !session) {
    return (
      <LoginView
        onAuthed={(next) => {
          setSession(next);
          setNeedsLogin(false);
        }}
        onCancel={session?.authMode === "local" ? () => setNeedsLogin(false) : undefined}
      />
    );
  }

  return (
    <div className="grid h-full min-w-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] bg-ink text-paper md:grid-cols-[240px_minmax(0,1fr)] md:grid-rows-1">
      <Sidebar
        project={project}
        channels={channels}
        dms={dms}
        selection={selection}
        user={session.user}
        authMode={session.authMode}
        onSelect={setSelection}
        onCreateRoom={createRoom}
        onLogout={() => void logout()}
        onLogin={() => setNeedsLogin(true)}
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
