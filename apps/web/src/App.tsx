import { useCallback, useEffect, useState } from "react";
import { api, type ActiveAgentRun, type AuthSessionInfo, type Card, type ConnectedRunnerInfo, type Organization, type Project, type Room, type SavedMessage } from "./api";
import { AgentsView } from "./components/AgentsView";
import { Board } from "./components/Board";
import { CardRoom } from "./components/CardRoom";
import { CollectiveView } from "./components/CollectiveView";
import { LoginView } from "./components/LoginView";
import { RoomView } from "./components/RoomView";
import { SavedView } from "./components/SavedView";
import { SettingsView } from "./components/SettingsView";
import { Sidebar, type Selection } from "./components/Sidebar";

export function App() {
  const [session, setSession] = useState<AuthSessionInfo | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [channels, setChannels] = useState<Room[]>([]);
  const [dms, setDms] = useState<Room[]>([]);
  const [selection, setSelection] = useState<Selection>({ type: "board" });
  const [error, setError] = useState<string | null>(null);
  const [agentsRunning, setAgentsRunning] = useState(0);
  const [runnerOnline, setRunnerOnline] = useState(false);

  const refreshRooms = useCallback(async (projectId: string) => {
    const [nextChannels, nextDms] = await Promise.all([
      api<Room[]>(`/api/rooms?projectId=${projectId}&kind=channel`),
      api<Room[]>(`/api/rooms?projectId=${projectId}&kind=dm`),
    ]);
    setChannels(nextChannels);
    setDms(nextDms);
  }, []);

  const loadWorkspace = useCallback(
    async (preferredProjectId?: string) => {
      const orgs = await api<Organization[]>("/api/organizations");
      setOrganizations(orgs);
      const storedOrg = localStorage.getItem("viocode.organizationId");
      const serverOrg = session?.user.activeOrganizationId;
      const active =
        orgs.find((item) => item.id === storedOrg) ??
        orgs.find((item) => item.id === serverOrg) ??
        orgs.find((item) => item.kind === "personal") ??
        orgs[0] ??
        null;
      if (active) {
        localStorage.setItem("viocode.organizationId", active.id);
        setOrganization(active);
        if (active.id !== serverOrg) {
          await api("/api/organizations/active", { method: "POST", body: JSON.stringify({ organizationId: active.id }) });
        }
      }
      const nextProjects = await api<Project[]>("/api/projects");
      setProjects(nextProjects);
      const storedProject = preferredProjectId ?? localStorage.getItem("viocode.projectId");
      const nextProject = nextProjects.find((item) => item.id === storedProject) ?? nextProjects[0] ?? null;
      setProject(nextProject);
      if (nextProject) {
        localStorage.setItem("viocode.projectId", nextProject.id);
        await refreshRooms(nextProject.id);
        setError(null);
      } else {
        setChannels([]);
        setDms([]);
        setError(null);
      }
    },
    [refreshRooms, session?.user.activeOrganizationId],
  );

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
    void loadWorkspace().catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "API is not reachable. Start it with npm run dev.");
    });
  }, [loadWorkspace, session]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    async function poll() {
      try {
        const [runs, runners] = await Promise.all([
          api<ActiveAgentRun[]>("/api/agent-runs/active"),
          api<ConnectedRunnerInfo[]>("/api/runners"),
        ]);
        if (cancelled) return;
        setAgentsRunning(runs.length);
        setRunnerOnline(runners.length > 0);
      } catch {
        if (!cancelled) {
          setAgentsRunning(0);
          setRunnerOnline(false);
        }
      }
    }
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [session]);

  async function switchOrganization(organizationId: string) {
    await api("/api/organizations/active", { method: "POST", body: JSON.stringify({ organizationId }) });
    localStorage.setItem("viocode.organizationId", organizationId);
    localStorage.removeItem("viocode.projectId");
    setProject(null);
    setProjects([]);
    setChannels([]);
    setDms([]);
    setSelection({ type: "board" });
    await loadWorkspace();
  }

  async function selectProject(projectId: string) {
    const next = projects.find((item) => item.id === projectId) ?? (await api<Project>(`/api/projects/${projectId}`));
    setProject(next);
    localStorage.setItem("viocode.projectId", next.id);
    await refreshRooms(next.id);
    setSelection({ type: "board" });
  }

  async function createProject(name: string, repoRoot: string) {
    const created = await api<Project>("/api/projects", {
      method: "POST",
      body: JSON.stringify({ name, repoRoot: repoRoot.trim() || null }),
    });
    await loadWorkspace(created.id);
    setSelection({ type: "board" });
  }

  async function createRoom(kind: "channel" | "dm", title: string, workingDir?: string) {
    if (!project) {
      setError("Create a board in this workspace before adding a room.");
      return;
    }
    const room = await api<Room>("/api/rooms", {
      method: "POST",
      body: JSON.stringify({ projectId: project.id, kind, title, workingDir: workingDir?.trim() || null }),
    });
    await refreshRooms(project.id);
    setSelection({ type: "room", roomId: room.id, kind });
  }

  async function deleteRoom(roomId: string) {
    if (!project) return;
    await api(`/api/rooms/${roomId}`, { method: "DELETE" });
    await refreshRooms(project.id);
    if (selection.type === "room" && selection.roomId === roomId) setSelection({ type: "board" });
    if (selection.type === "card") setSelection({ type: "board" });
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
        organization={organization}
        organizations={organizations}
        project={project}
        projects={projects}
        channels={channels}
        dms={dms}
        selection={selection}
        user={session.user}
        authMode={session.authMode}
        onSelect={setSelection}
        onSelectProject={(projectId) => void selectProject(projectId)}
        onSwitchOrganization={(organizationId) => void switchOrganization(organizationId)}
        onCreateRoom={createRoom}
        onDeleteRoom={(roomId) => void deleteRoom(roomId)}
        onLogout={() => void logout()}
        onLogin={() => setNeedsLogin(true)}
        agentsRunning={agentsRunning}
        runnerOnline={runnerOnline}
      />
      <main className="flex min-h-0 min-w-0 flex-col overflow-hidden">
        {error && !project ? <p className="p-6 text-sm text-deny">{error}</p> : null}
        {selection.type === "board" ? (
          <Board
            project={project}
            projects={projects}
            agentsRunning={agentsRunning}
            onOpenCard={(card) => setSelection({ type: "card", cardId: card.id })}
            onSelectProject={(projectId) => void selectProject(projectId)}
            onCreateProject={createProject}
            onProject={(next) => {
              setProject(next);
              setProjects((rows) => rows.map((row) => (row.id === next.id ? next : row)));
            }}
          />
        ) : null}
        {selection.type === "card" ? (
          <CardRoom
            cardId={selection.cardId}
            onBack={() => setSelection({ type: "board" })}
            onDeleted={() => {
              if (project) void refreshRooms(project.id);
              setSelection({ type: "board" });
            }}
            onOpenCard={(cardId) => setSelection({ type: "card", cardId })}
          />
        ) : null}
        {project && selection.type === "room" ? (
          <RoomView
            roomId={selection.roomId}
            project={project}
            onBack={() => setSelection({ type: "board" })}
            onDeleted={() => {
              void refreshRooms(project.id);
              setSelection({ type: "board" });
            }}
            onPromoted={(card: Card) => {
              void refreshRooms(project.id);
              setSelection({ type: "card", cardId: card.id });
            }}
            onOpenCard={(cardId) => setSelection({ type: "card", cardId })}
          />
        ) : null}
        {selection.type === "saved" ? (
          <SavedView
            onJump={(item: SavedMessage) => {
              void (async () => {
                if (item.projectId !== project?.id) await selectProject(item.projectId);
                if (item.cardId) setSelection({ type: "card", cardId: item.cardId });
                else setSelection({ type: "room", roomId: item.roomId, kind: item.roomKind === "dm" ? "dm" : "channel" });
              })();
            }}
          />
        ) : null}
        {selection.type === "agents" ? <AgentsView project={project} /> : null}
        {selection.type === "collective" ? <CollectiveView /> : null}
        {selection.type === "settings" ? (
          <SettingsView
            project={project}
            onProject={(next) => {
              setProject(next);
              setProjects((rows) => rows.map((row) => (row.id === next.id ? next : row)));
            }}
            onOrganizationsChanged={() => void loadWorkspace(project?.id)}
          />
        ) : null}
      </main>
    </div>
  );
}
