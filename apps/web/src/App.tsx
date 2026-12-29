import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  setHostedUi,
  type ActiveAgentRun,
  type AgentProfile,
  type AuthSessionInfo,
  type Card,
  type ConnectedRunnerInfo,
  type Organization,
  type Project,
  type ProjectGroup,
  type Room,
  type SavedMessage,
  type DmCandidate,
} from "./api";
import { AgentsView } from "./components/AgentsView";
import { Board } from "./components/Board";
import { CardRoom } from "./components/CardRoom";
import { CollectiveView } from "./components/CollectiveView";
import { LoginView } from "./components/LoginView";
import { RoomsView } from "./components/RoomsView";
import { RoomView } from "./components/RoomView";
import { DmPicker } from "./components/DmPicker";
import { SavedView } from "./components/SavedView";
import { BoardSettingsView } from "./components/BoardSettingsView";
import { SettingsView } from "./components/SettingsView";
import { Sidebar, type Selection } from "./components/Sidebar";
import { isOrgAdminRole, parseSettingsHash, settingsHash, type SettingsArea } from "./settings-nav";
import { projectSearchHint } from "./project-groups";
import { Icon } from "./components/icons";
import { useNarrowScreen } from "./use-narrow";

export function App() {
  const [session, setSession] = useState<AuthSessionInfo | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [groups, setGroups] = useState<ProjectGroup[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [channels, setChannels] = useState<Room[]>([]);
  const [dms, setDms] = useState<Room[]>([]);
  const [cardRooms, setCardRooms] = useState<Room[]>([]);
  const [selection, setSelection] = useState<Selection>({ type: "board" });
  const [settingsArea, setSettingsArea] = useState<SettingsArea>("personal");
  const [focusRunners, setFocusRunners] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [agentsRunning, setAgentsRunning] = useState(0);
  const [activeRuns, setActiveRuns] = useState<ActiveAgentRun[]>([]);
  const [runners, setRunners] = useState<ConnectedRunnerInfo[]>([]);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [boardCreateTick, setBoardCreateTick] = useState(0);
  const [cardCreateTick, setCardCreateTick] = useState(0);
  const [dmPickerOpen, setDmPickerOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const narrow = useNarrowScreen();
  const projectIdRef = useRef<string | null>(null);
  projectIdRef.current = project?.id ?? null;

  const refreshDms = useCallback(async () => {
    setDms(await api<Room[]>("/api/dms"));
  }, []);

  const refreshRooms = useCallback(async (projectId: string) => {
    const [nextChannels, nextCards] = await Promise.all([
      api<Room[]>(`/api/rooms?projectId=${projectId}&kind=channel`),
      api<Room[]>(`/api/rooms?projectId=${projectId}&kind=card`),
    ]);
    setChannels(nextChannels);
    setCardRooms(nextCards);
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
      const [nextProjects, nextGroups] = await Promise.all([api<Project[]>("/api/projects"), api<ProjectGroup[]>("/api/project-groups")]);
      setProjects(nextProjects);
      setGroups(nextGroups);
      await refreshDms();
      const storedProject = preferredProjectId ?? localStorage.getItem("viocode.projectId");
      const nextProject = nextProjects.find((item) => item.id === storedProject) ?? nextProjects[0] ?? null;
      setProject(nextProject);
      if (nextProject) {
        localStorage.setItem("viocode.projectId", nextProject.id);
        await refreshRooms(nextProject.id);
        setError(null);
      } else {
        setChannels([]);
        setCardRooms([]);
        setError(null);
      }
    },
    [refreshDms, refreshRooms, session?.user.activeOrganizationId],
  );

  useEffect(() => {
    api<AuthSessionInfo>("/api/auth/me")
      .then((next) => {
        setHostedUi(Boolean(next.hosted));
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
      setError(reason instanceof Error ? reason.message : session?.hosted ? "The Viocode API is not reachable." : "API is not reachable. Start it with npm run dev.");
    });
  }, [loadWorkspace, session]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    async function poll() {
      try {
        const [runs, nextRunners, nextAgents, nextProjects] = await Promise.all([
          api<ActiveAgentRun[]>("/api/agent-runs/active"),
          api<ConnectedRunnerInfo[]>("/api/runners"),
          api<AgentProfile[]>("/api/agent-profiles"),
          api<Project[]>("/api/projects"),
        ]);
        if (cancelled) return;
        setActiveRuns(runs);
        setAgentsRunning(runs.length);
        setRunners(nextRunners);
        setAgents(nextAgents);
        setProjects(nextProjects);
        const currentId = projectIdRef.current;
        const updated = currentId ? nextProjects.find((item) => item.id === currentId) : null;
        if (updated) {
          setProject(updated);
          await refreshRooms(updated.id);
        } else if (currentId) {
          const fallback = nextProjects[0] ?? null;
          setProject(fallback);
          setSelection({ type: "board" });
          if (fallback) {
            localStorage.setItem("viocode.projectId", fallback.id);
            await refreshRooms(fallback.id);
          } else {
            localStorage.removeItem("viocode.projectId");
            setChannels([]);
            setCardRooms([]);
          }
        } else if (!currentId && nextProjects[0]) {
          setProject(nextProjects[0]);
          localStorage.setItem("viocode.projectId", nextProjects[0].id);
          await refreshRooms(nextProjects[0].id);
        }
      } catch {
        if (!cancelled) {
          setActiveRuns([]);
          setAgentsRunning(0);
          setRunners([]);
        }
      }
    }
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [refreshRooms, session]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
      }
      if (event.key === "Escape") {
        setSearchOpen(false);
        setNavOpen(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!narrow) setNavOpen(false);
  }, [narrow]);

  useEffect(() => {
    function applyHash() {
      const parsed = parseSettingsHash(window.location.hash);
      if (!parsed) return;
      if (parsed.area === "board") {
        setSelection({ type: "board-settings" });
        setNavOpen(false);
        return;
      }
      setSettingsArea(parsed.area);
      setFocusRunners(Boolean(parsed.runners));
      setSelection({ type: "settings" });
      setNavOpen(false);
    }
    applyHash();
    window.addEventListener("hashchange", applyHash);
    return () => window.removeEventListener("hashchange", applyHash);
  }, []);

  function closeNav() {
    setNavOpen(false);
  }

  function openSettings(area: SettingsArea = "personal", runners = false) {
    setSettingsArea(area);
    setFocusRunners(runners);
    setSelection({ type: "settings" });
    window.location.hash = settingsHash(area, runners);
    closeNav();
  }

  function openBoardSettings() {
    setSelection({ type: "board-settings" });
    window.location.hash = settingsHash("board");
    closeNav();
  }

  async function switchOrganization(organizationId: string) {
    await api("/api/organizations/active", { method: "POST", body: JSON.stringify({ organizationId }) });
    localStorage.setItem("viocode.organizationId", organizationId);
    localStorage.removeItem("viocode.projectId");
    setProject(null);
    setProjects([]);
    setGroups([]);
    setChannels([]);
    setDms([]);
    setCardRooms([]);
    setSelection({ type: "board" });
    closeNav();
    await loadWorkspace();
  }

  async function selectProject(projectId: string) {
    const next = projects.find((item) => item.id === projectId) ?? (await api<Project>(`/api/projects/${projectId}`));
    setProject(next);
    localStorage.setItem("viocode.projectId", next.id);
    await refreshRooms(next.id);
    setSelection({ type: "board" });
    closeNav();
  }

  async function createProject(name: string, repoRoot: string, groupId: string | null) {
    const created = await api<Project>("/api/projects", {
      method: "POST",
      body: JSON.stringify({ name, repoRoot: repoRoot.trim() || null, groupId }),
    });
    await loadWorkspace(created.id);
    setSelection({ type: "board" });
    closeNav();
  }

  async function createGroup(name: string) {
    await api<ProjectGroup>("/api/project-groups", { method: "POST", body: JSON.stringify({ name }) });
    setGroups(await api<ProjectGroup[]>("/api/project-groups"));
  }

  async function renameGroup(groupId: string, name: string) {
    await api<ProjectGroup>(`/api/project-groups/${groupId}`, { method: "PATCH", body: JSON.stringify({ name }) });
    setGroups(await api<ProjectGroup[]>("/api/project-groups"));
  }

  async function deleteGroup(groupId: string) {
    await api(`/api/project-groups/${groupId}`, { method: "DELETE" });
    const [nextProjects, nextGroups] = await Promise.all([api<Project[]>("/api/projects"), api<ProjectGroup[]>("/api/project-groups")]);
    setProjects(nextProjects);
    setGroups(nextGroups);
    setProject((current) => (current ? nextProjects.find((item) => item.id === current.id) ?? current : current));
  }

  async function moveProject(projectId: string, groupId: string | null) {
    const updated = await api<Project>(`/api/projects/${projectId}`, { method: "PATCH", body: JSON.stringify({ groupId }) });
    setProjects((rows) => rows.map((row) => (row.id === updated.id ? updated : row)));
    setProject((current) => (current?.id === updated.id ? updated : current));
  }

  async function renameProject(projectId: string, name: string) {
    const updated = await api<Project>(`/api/projects/${projectId}`, { method: "PATCH", body: JSON.stringify({ name }) });
    setProjects((rows) => rows.map((row) => (row.id === updated.id ? updated : row)));
    setProject((current) => (current?.id === updated.id ? updated : current));
  }

  async function deleteProject(projectId: string) {
    await api(`/api/projects/${projectId}`, { method: "DELETE" });
    const remaining = projects.filter((item) => item.id !== projectId);
    setProjects(remaining);
    if (project?.id === projectId) {
      const next = remaining[0] ?? null;
      setProject(next);
      setSelection({ type: "board" });
      if (next) {
        localStorage.setItem("viocode.projectId", next.id);
        await refreshRooms(next.id);
      } else {
        localStorage.removeItem("viocode.projectId");
        setChannels([]);
        setCardRooms([]);
      }
    }
  }

  async function createRoom(kind: "channel" | "dm", title: string, workingDir?: string) {
    if (kind === "dm") {
      setDmPickerOpen(true);
      return;
    }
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
    closeNav();
  }

  async function openDirectMessage(candidate: DmCandidate) {
    const room = await api<Room>("/api/dms", {
      method: "POST",
      body: JSON.stringify({ peerKind: candidate.peerKind, peerId: candidate.peerId }),
    });
    await refreshDms();
    setDmPickerOpen(false);
    setSelection({ type: "room", roomId: room.id, kind: "dm" });
    closeNav();
  }

  async function deleteRoom(roomId: string) {
    await api(`/api/rooms/${roomId}`, { method: "DELETE" });
    if (project) await refreshRooms(project.id);
    await refreshDms();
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

  const runner = runners[0] ?? null;
  const runnerOnline = runners.length > 0;
  const cliList = runner
    ? (["claude", "codex", "opencode"] as const).filter((name) => runner.clis[name]).join(", ")
    : "";
  const hostLabel = runner ? `Runner online${cliList ? ` · ${cliList}` : ""}` : "Runner offline";

  const searchHits = useMemo(() => {
    const q = search.trim().toLowerCase();
    const hits: Array<{ id: string; label: string; hint: string; go: () => void }> = [];
    for (const item of projects) {
      hits.push({ id: `p-${item.id}`, label: item.name, hint: projectSearchHint(item, groups), go: () => void selectProject(item.id) });
    }
    for (const group of groups) {
      hits.push({
        id: `g-${group.id}`,
        label: group.name,
        hint: "Project group",
        go: () => {
          const first = projects.find((item) => item.groupId === group.id);
          if (first) void selectProject(first.id);
        },
      });
    }
    for (const room of cardRooms) {
      hits.push({
        id: `c-${room.id}`,
        label: room.title,
        hint: "Card room",
        go: () => room.cardId && setSelection({ type: "card", cardId: room.cardId }),
      });
    }
    for (const room of channels) {
      hits.push({ id: `ch-${room.id}`, label: `#${room.title}`, hint: "Channel", go: () => setSelection({ type: "room", roomId: room.id, kind: "channel" }) });
    }
    for (const room of dms) {
      hits.push({ id: `dm-${room.id}`, label: room.title, hint: "Direct message", go: () => setSelection({ type: "room", roomId: room.id, kind: "dm" }) });
    }
    return hits.filter((item) => !q || item.label.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q)).slice(0, 12);
  }, [cardRooms, channels, dms, groups, projects, search]);

  if (!authReady) return <p className="p-6 text-sm text-muted">Loading Viocode.</p>;
  if (needsLogin || !session) {
    const path = window.location.pathname;
    const initialMode = path === "/signup" || path === "/register" ? "register" : "login";
    return (
      <LoginView
        initialMode={initialMode}
        onAuthed={(next) => {
          setHostedUi(Boolean(next.hosted));
          setSession(next);
          setNeedsLogin(false);
          if (path === "/login" || path === "/signin" || path === "/signup" || path === "/register") {
            window.history.replaceState({}, "", "/");
          }
        }}
        onCancel={session?.authMode === "local" ? () => setNeedsLogin(false) : undefined}
      />
    );
  }

  return (
    <div className={`shell ${navOpen ? "nav-open" : ""}`}>
      <div className="window">
        <header className="titlebar">
          <button
            type="button"
            className="nav-toggle"
            aria-label={navOpen ? "Close workspace menu" : "Open workspace menu"}
            aria-expanded={navOpen}
            aria-controls="workspace-drawer"
            onClick={() => setNavOpen((value) => !value)}
          >
            <Icon name={navOpen ? "x" : "menu"} />
          </button>
          <div className="brand">
            <i className="diamond" />
            <b>Viocode</b>
          </div>
          <button
            type="button"
            className="titlebar-runner"
            onClick={() => openSettings("personal", true)}
            aria-label={runnerOnline ? "Runner online" : "Runner offline"}
          >
            <i className={runnerOnline ? "pulse" : "dot"} style={runnerOnline ? undefined : { background: "#91988f" }} />
            <span>{runnerOnline ? "Online" : "Offline"}</span>
          </button>
          <div className="chrome-right">
            <i className="dot" style={{ width: 5, height: 5, background: runnerOnline ? undefined : "#91988f" }} />
            {hostLabel}
          </div>
        </header>
        <div className="app">
          {navOpen ? <button type="button" className="nav-backdrop" aria-label="Close workspace menu" onClick={closeNav} /> : null}
          <Sidebar
            organization={organization}
            organizations={organizations}
            project={project}
            projects={projects}
            groups={groups}
            channels={channels}
            dms={dms}
            cardRooms={cardRooms}
            selection={selection}
            user={session.user}
            authMode={session.authMode}
            agents={agents}
            runner={runner}
            drawerOpen={navOpen}
            onSelect={(next) => {
              if (next.type === "settings") openSettings("personal", Boolean(next.runners));
              else {
                setSelection(next);
                closeNav();
              }
            }}
            onSelectProject={(projectId) => void selectProject(projectId)}
            onSwitchOrganization={(organizationId) => void switchOrganization(organizationId)}
            onCreateRoom={createRoom}
            onNewDm={() => setDmPickerOpen(true)}
            onDeleteRoom={(roomId) => void deleteRoom(roomId)}
            onNewBoard={() => {
              setSelection({ type: "board" });
              setBoardCreateTick((value) => value + 1);
              closeNav();
            }}
            onNewCard={() => {
              setSelection({ type: "board" });
              setCardCreateTick((value) => value + 1);
              closeNav();
            }}
            onCreateGroup={createGroup}
            onRenameGroup={renameGroup}
            onDeleteGroup={deleteGroup}
            onMoveProject={moveProject}
            onRenameProject={renameProject}
            onDeleteProject={deleteProject}
            canDeleteBoards={isOrgAdminRole(organization?.role)}
            onLogout={() => {
              closeNav();
              void logout();
            }}
            onLogin={() => {
              closeNav();
              setNeedsLogin(true);
            }}
            onSearch={() => {
              closeNav();
              setSearchOpen(true);
            }}
            agentsRunning={agentsRunning}
            runnerOnline={runnerOnline}
          />
          <main className="main">
            {error && !project ? <p className="p-6 text-sm text-deny">{error}</p> : null}
            {selection.type === "board" ? (
              <Board
                project={project}
                projects={projects}
                groups={groups}
                organization={organization}
                agents={agents}
                activeRuns={activeRuns}
                agentsRunning={agentsRunning}
                user={session.user}
                hosted={Boolean(session.hosted)}
                onOpenCard={(card) => {
                  setSelection({ type: "card", cardId: card.id });
                  closeNav();
                }}
                onSelectProject={(projectId) => void selectProject(projectId)}
                onCreateProject={createProject}
                onProject={(next) => {
                  setProject(next);
                  setProjects((rows) => rows.map((row) => (row.id === next.id ? next : row)));
                }}
                onOpenCollective={() => {
                  setSelection({ type: "collective" });
                  closeNav();
                }}
                onOpenBoardSettings={openBoardSettings}
                createBoardTick={boardCreateTick}
                createCardTick={cardCreateTick}
              />
            ) : null}
            {selection.type === "rooms" ? (
              <RoomsView
                project={project}
                channels={channels}
                cardRooms={cardRooms}
                dms={dms}
                onOpenChannel={(roomId) => {
                  setSelection({ type: "room", roomId, kind: "channel" });
                  closeNav();
                }}
                onOpenCard={(cardId) => {
                  setSelection({ type: "card", cardId });
                  closeNav();
                }}
                onOpenDm={(roomId) => {
                  setSelection({ type: "room", roomId, kind: "dm" });
                  closeNav();
                }}
                onCreateRoom={createRoom}
                onNewDm={() => setDmPickerOpen(true)}
                onCreatedCard={(cardId) => {
                  if (project) void refreshRooms(project.id);
                  setSelection({ type: "card", cardId });
                  closeNav();
                }}
              />
            ) : null}
            {selection.type === "card" ? (
              <CardRoom
                cardId={selection.cardId}
                project={project}
                onBack={() => setSelection({ type: "board" })}
                onDeleted={() => {
                  if (project) void refreshRooms(project.id);
                  setSelection({ type: "board" });
                }}
                onOpenCard={(cardId) => setSelection({ type: "card", cardId })}
              />
            ) : null}
            {selection.type === "room" ? (
              <RoomView
                roomId={selection.roomId}
                project={project}
                onBack={() => setSelection({ type: "rooms" })}
                onDeleted={() => {
                  if (project) void refreshRooms(project.id);
                  void refreshDms();
                  setSelection({ type: "rooms" });
                }}
                onPromoted={(card: Card) => {
                  if (project) void refreshRooms(project.id);
                  setSelection({ type: "card", cardId: card.id });
                }}
                onOpenCard={(cardId) => setSelection({ type: "card", cardId })}
              />
            ) : null}
            {selection.type === "saved" ? (
              <SavedView
                onJump={(item: SavedMessage) => {
                  void (async () => {
                    if (item.roomKind === "dm") {
                      setSelection({ type: "room", roomId: item.roomId, kind: "dm" });
                      return;
                    }
                    if (item.projectId && item.projectId !== project?.id) await selectProject(item.projectId);
                    if (item.cardId) setSelection({ type: "card", cardId: item.cardId });
                    else setSelection({ type: "room", roomId: item.roomId, kind: "channel" });
                  })();
                }}
              />
            ) : null}
            {selection.type === "agents" ? <AgentsView project={project} canManage={isOrgAdminRole(organization?.role)} /> : null}
            {selection.type === "collective" ? <CollectiveView canManage={isOrgAdminRole(organization?.role)} /> : null}
            {selection.type === "settings" ? (
              <SettingsView
                project={project}
                organization={organization}
                user={session.user}
                hosted={Boolean(session.hosted)}
                publicUrl={session.publicUrl ?? null}
                area={settingsArea}
                focusRunners={focusRunners}
                onArea={(area) => openSettings(area)}
                onOpenBoardSettings={openBoardSettings}
                onOrganizationsChanged={() => void loadWorkspace(project?.id)}
                onUserChanged={(user) => setSession((current) => (current ? { ...current, user } : current))}
              />
            ) : null}
            {selection.type === "board-settings" ? (
              <BoardSettingsView
                project={project}
                hosted={Boolean(session.hosted)}
                canDelete={isOrgAdminRole(organization?.role)}
                onProject={(next) => {
                  setProject(next);
                  setProjects((rows) => rows.map((row) => (row.id === next.id ? next : row)));
                }}
                onDeleted={(projectId) => deleteProject(projectId)}
                onBack={() => setSelection({ type: "board" })}
              />
            ) : null}
          </main>
        </div>
      </div>
      {dmPickerOpen ? <DmPicker onPick={openDirectMessage} onClose={() => setDmPickerOpen(false)} /> : null}
      {searchOpen ? (
        <div className="overlay" onClick={() => setSearchOpen(false)}>
          <div className="palette" onClick={(event) => event.stopPropagation()}>
            <input
              autoFocus
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search workspace"
              aria-label="Search workspace"
            />
            {searchHits.map((hit) => (
              <button
                key={hit.id}
                type="button"
                onClick={() => {
                  hit.go();
                  setSearchOpen(false);
                  setSearch("");
                  closeNav();
                }}
              >
                {hit.label} <span className="muted">· {hit.hint}</span>
              </button>
            ))}
            {searchHits.length === 0 ? <p className="muted" style={{ padding: "10px 14px" }}>No matches.</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
