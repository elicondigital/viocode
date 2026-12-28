import { useEffect, useState, type ReactNode } from "react";
import { api, type AgentProfile, type Organization, type Project, type ProjectAgentRole, type Room, type UserAccount } from "../api";
import { AgentAvatar } from "./AgentAvatar";

export type Selection =
  | { type: "board" }
  | { type: "card"; cardId: string }
  | { type: "room"; roomId: string; kind: "channel" | "dm" }
  | { type: "settings" }
  | { type: "agents" }
  | { type: "saved" }
  | { type: "collective" };

interface SidebarProps {
  organization: Organization | null;
  organizations: Organization[];
  project: Project | null;
  projects: Project[];
  channels: Room[];
  dms: Room[];
  selection: Selection;
  user: UserAccount;
  authMode: "local" | "required";
  onSelect: (selection: Selection) => void;
  onSelectProject: (projectId: string) => void;
  onSwitchOrganization: (organizationId: string) => void;
  onCreateRoom: (kind: "channel" | "dm", title: string, workingDir?: string) => Promise<void>;
  onDeleteRoom: (roomId: string) => void;
  onLogout: () => void;
  onLogin: () => void;
  agentsRunning?: number;
  runnerOnline?: boolean;
}

export function Sidebar({
  organization,
  organizations,
  project,
  projects,
  channels,
  dms,
  selection,
  user,
  authMode,
  onSelect,
  onSelectProject,
  onSwitchOrganization,
  onCreateRoom,
  onDeleteRoom,
  onLogout,
  onLogin,
  agentsRunning = 0,
  runnerOnline = false,
}: SidebarProps) {
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [roles, setRoles] = useState<ProjectAgentRole[]>([]);

  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      try {
        const nextAgents = await api<AgentProfile[]>("/api/agent-profiles");
        if (!cancelled) setAgents(nextAgents);
        if (!project) {
          if (!cancelled) setRoles([]);
          return;
        }
        const nextRoles = await api<ProjectAgentRole[]>(`/api/projects/${project.id}/agent-roles`);
        if (!cancelled) setRoles(nextRoles);
      } catch {
        if (!cancelled) {
          setAgents([]);
          setRoles([]);
        }
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [organization?.id, project?.id, selection]);

  return (
    <aside className="flex max-h-[34vh] flex-col overflow-hidden border-b border-line bg-panel md:h-full md:max-h-none md:border-r md:border-b-0">
      <div className="flex items-center justify-between gap-2 px-4 py-3 md:py-4">
        <div className="flex items-center gap-2">
          <span className="inline-block h-3 w-3 rotate-45 bg-signal" aria-hidden="true" />
          <div>
            <div className="text-sm font-semibold tracking-tight">Viocode</div>
            <div className="hidden font-mono text-[11px] text-muted md:block">viocode.elicon.io</div>
          </div>
        </div>
        {agentsRunning > 0 ? (
          <span className="rounded-full border border-signal/30 bg-signal/10 px-2 py-0.5 font-mono text-[10px] text-signal">
            {agentsRunning} running
          </span>
        ) : null}
      </div>
      <div className="px-3 pb-2 md:pb-3">
        <label className="block font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
          Workspace
          <select
            value={organization?.id ?? ""}
            onChange={(event) => onSwitchOrganization(event.target.value)}
            aria-label="Workspace"
            className="mt-1 w-full rounded-md border border-line bg-ink px-2 py-1.5 text-sm text-paper"
          >
            {organizations.map((item) => (
              <option key={item.id} value={item.id}>
                {item.kind === "personal" ? "Personal" : item.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="hidden px-4 pb-3 font-mono text-[11px] uppercase tracking-[0.14em] text-muted md:block">
        {project?.name ?? "No project"}
      </div>
      <div className="flex gap-1 overflow-x-auto px-2 pb-2 md:hidden">
        <Chip active={selection.type === "board"} onClick={() => onSelect({ type: "board" })}>
          Boards
        </Chip>
        <Chip active={selection.type === "agents"} onClick={() => onSelect({ type: "agents" })}>
          Agents
        </Chip>
        <Chip active={selection.type === "collective"} onClick={() => onSelect({ type: "collective" })}>
          Collective
        </Chip>
        <Chip active={selection.type === "saved"} onClick={() => onSelect({ type: "saved" })}>
          Saved
        </Chip>
        <Chip active={selection.type === "settings"} onClick={() => onSelect({ type: "settings" })}>
          Settings
        </Chip>
      </div>
      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <div className="hidden md:block">
          <NavButton active={selection.type === "board"} onClick={() => onSelect({ type: "board" })}>
            Boards
          </NavButton>
          <NavButton active={selection.type === "agents"} onClick={() => onSelect({ type: "agents" })}>
            Agents
          </NavButton>
          <NavButton active={selection.type === "collective"} onClick={() => onSelect({ type: "collective" })}>
            Collective Consciousness
          </NavButton>
          <NavButton active={selection.type === "saved"} onClick={() => onSelect({ type: "saved" })}>
            Saved
          </NavButton>
          <NavButton active={selection.type === "settings"} onClick={() => onSelect({ type: "settings" })}>
            Settings
          </NavButton>
        </div>
        <div className="hidden md:block">
          <Section label="Boards" />
          {projects.map((item) => (
            <NavButton key={item.id} active={project?.id === item.id && selection.type === "board"} onClick={() => onSelectProject(item.id)}>
              {item.name}
            </NavButton>
          ))}
        </div>
        <Section label="Rooms" />
        {channels.map((room) => (
          <RoomRow
            key={room.id}
            room={room}
            active={selection.type === "room" && selection.roomId === room.id}
            onSelect={() => onSelect({ type: "room", roomId: room.id, kind: "channel" })}
            onDelete={() => onDeleteRoom(room.id)}
          />
        ))}
        <RoomForm kind="channel" onCreate={onCreateRoom} />
        <Section label="Direct" />
        {dms.map((room) => {
          const agent = matchDmAgent(room.title, agents);
          const role = agent ? roles.find((item) => item.agentId === agent.id) : undefined;
          return (
            <RoomRow
              key={room.id}
              room={room}
              active={selection.type === "room" && selection.roomId === room.id}
              onSelect={() => onSelect({ type: "room", roomId: room.id, kind: "dm" })}
              onDelete={() => onDeleteRoom(room.id)}
              avatar={agent ? <AgentAvatar name={agent.name} avatarUrl={agent.avatarUrl} size={18} /> : null}
              role={role?.role ?? null}
            />
          );
        })}
        <RoomForm kind="dm" onCreate={onCreateRoom} />
      </nav>
      <div className="border-t border-line px-4 py-2 md:py-3">
        <div className="mb-2 hidden items-center gap-1.5 rounded-full border border-line bg-ink px-2 py-0.5 md:inline-flex">
          <span className={`h-1.5 w-1.5 rounded-full ${runnerOnline ? "bg-ok" : "bg-muted"}`} />
          <span className="font-mono text-[10px] text-muted">{runnerOnline ? "Runner online" : "Runner offline"}</span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-sm">{user.displayName}</div>
            <div className="truncate font-mono text-[11px] text-muted">@{user.handle}</div>
          </div>
          {authMode === "local" && user.id === "local" ? (
            <button type="button" onClick={onLogin} className="text-xs text-signal">
              Sign in
            </button>
          ) : (
            <button type="button" onClick={onLogout} className="text-xs text-muted hover:text-paper">
              Log out
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`shrink-0 rounded-full border px-2.5 py-1 text-xs ${
        active ? "border-signal/40 bg-signal/10 text-paper" : "border-line text-muted"
      }`}
    >
      {children}
    </button>
  );
}

function Section({ label }: { label: string }) {
  return <div className="px-2 pt-4 pb-1 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">{label}</div>;
}

function NavButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`block w-full rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
        active ? "bg-panel-2 text-paper" : "text-muted hover:bg-panel-2 hover:text-paper"
      }`}
    >
      {children}
    </button>
  );
}

function matchDmAgent(title: string, agents: AgentProfile[]): AgentProfile | null {
  const needle = title.trim().replace(/^@/, "").toLowerCase();
  return agents.find((agent) => agent.handle === needle || agent.name.toLowerCase() === needle) ?? null;
}

function RoomRow({
  room,
  active,
  onSelect,
  onDelete,
  avatar,
  role,
}: {
  room: Room;
  active: boolean;
  onSelect: () => void;
  onDelete: () => void;
  avatar?: ReactNode;
  role?: string | null;
}) {
  return (
    <div className={`flex items-center gap-1 rounded ${active ? "bg-panel-2" : ""}`}>
      <button type="button" onClick={onSelect} className={`flex min-w-0 flex-1 items-center gap-2 truncate px-2 py-1.5 text-left text-sm ${active ? "text-paper" : "text-muted hover:text-paper"}`}>
        {avatar}
        <span className="truncate">{room.title}</span>
        {role ? <span className="font-mono text-[10px] text-muted">{role}</span> : null}
      </button>
      <button
        type="button"
        aria-label={`Delete ${room.title}`}
        onClick={() => {
          if (window.confirm(`Delete room "${room.title}"? This removes its messages.`)) onDelete();
        }}
        className="px-2 text-xs text-muted hover:text-deny"
      >
        ×
      </button>
    </div>
  );
}

function RoomForm({
  kind,
  onCreate,
}: {
  kind: "channel" | "dm";
  onCreate: (kind: "channel" | "dm", title: string, workingDir?: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [workingDir, setWorkingDir] = useState("");
  const label = kind === "channel" ? "New channel" : "New DM";

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="px-2 py-1 text-left text-xs text-muted hover:text-paper">
        + {label}
      </button>
    );
  }

  return (
    <form
      className="space-y-1 px-2 py-1"
      onSubmit={(event) => {
        event.preventDefault();
        const next = title.trim();
        if (!next) return;
        void onCreate(kind, next, workingDir)
          .then(() => {
            setTitle("");
            setWorkingDir("");
            setOpen(false);
          })
          .catch(() => undefined);
      }}
    >
      <input
        autoFocus
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder={kind === "channel" ? "Channel name" : "DM name"}
        aria-label={label}
        className="w-full rounded border border-line bg-ink px-2 py-1 text-sm"
      />
      <input
        value={workingDir}
        onChange={(event) => setWorkingDir(event.target.value)}
        placeholder="Working directory (optional)"
        aria-label="Working directory"
        className="w-full rounded border border-line bg-ink px-2 py-1 text-sm"
      />
      <button type="submit" className="w-full rounded bg-signal px-2 py-1 text-xs font-medium text-ink">
        Create
      </button>
    </form>
  );
}
