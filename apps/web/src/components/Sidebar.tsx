import { useEffect, useState } from "react";
import {
  api,
  type AgentProfile,
  type ConnectedRunnerInfo,
  type Organization,
  type Project,
  type ProjectAgentRole,
  type Room,
  type UserAccount,
} from "../api";
import { AgentAvatar } from "./AgentAvatar";
import { Icon } from "./icons";

export type Selection =
  | { type: "board" }
  | { type: "rooms" }
  | { type: "card"; cardId: string }
  | { type: "room"; roomId: string; kind: "channel" | "dm" }
  | { type: "settings"; runners?: boolean }
  | { type: "board-settings" }
  | { type: "agents" }
  | { type: "saved" }
  | { type: "collective" };

const PROJECT_COLORS = ["#d6ff4a", "#8eb7ff", "#e5a77e", "#c6b2ed", "#9be37a"];

interface SidebarProps {
  organization: Organization | null;
  organizations: Organization[];
  project: Project | null;
  projects: Project[];
  channels: Room[];
  dms: Room[];
  cardRooms: Room[];
  selection: Selection;
  user: UserAccount;
  authMode: "local" | "required";
  agents: AgentProfile[];
  runner: ConnectedRunnerInfo | null;
  onSelect: (selection: Selection) => void;
  onSelectProject: (projectId: string) => void;
  onSwitchOrganization: (organizationId: string) => void;
  onCreateRoom: (kind: "channel" | "dm", title: string, workingDir?: string) => Promise<void>;
  onNewDm: () => void;
  onDeleteRoom: (roomId: string) => void;
  onNewBoard: () => void;
  onNewCard: () => void;
  onLogout: () => void;
  onLogin: () => void;
  onSearch: () => void;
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
  cardRooms,
  selection,
  user,
  authMode,
  agents,
  runner,
  onSelect,
  onSelectProject,
  onSwitchOrganization,
  onCreateRoom,
  onNewDm,
  onDeleteRoom,
  onNewBoard,
  onNewCard,
  onLogout,
  onLogin,
  onSearch,
  runnerOnline = false,
}: SidebarProps) {
  const [roles, setRoles] = useState<ProjectAgentRole[]>([]);
  const [orgOpen, setOrgOpen] = useState(false);
  const [channelForm, setChannelForm] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      if (!project) {
        if (!cancelled) setRoles([]);
        return;
      }
      try {
        const nextRoles = await api<ProjectAgentRole[]>(`/api/projects/${project.id}/agent-roles`);
        if (!cancelled) setRoles(nextRoles);
      } catch {
        if (!cancelled) setRoles([]);
      }
    }
    void refresh();
    return () => {
      cancelled = true;
    };
  }, [project?.id]);

  const orgName = organization?.kind === "personal" ? organization.name || "Personal" : organization?.name ?? "Workspace";
  const orgLetter = orgName.trim().slice(0, 1).toUpperCase() || "V";
  const tools = runner ? (["claude", "codex", "opencode", "git"] as const).filter((name) => runner.clis[name]) : [];
  const computerName = runner?.hostname || runner?.name || "";

  return (
    <aside className="sidebar">
      <button type="button" className="workspace" onClick={() => setOrgOpen((value) => !value)}>
        <div className="orglogo">{orgLetter}</div>
        <div className="grow">
          <div className="wsname">{orgName}</div>
          <div className="wssub">{organization?.kind === "personal" ? "Personal workspace" : "Organization workspace"}</div>
        </div>
        <Icon name="updown" size={14} style={{ color: "#91988f" }} />
      </button>
      {orgOpen ? (
        <div style={{ marginBottom: 10 }}>
          {organizations.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav ${item.id === organization?.id ? "active" : ""}`}
              onClick={() => {
                onSwitchOrganization(item.id);
                setOrgOpen(false);
              }}
            >
              <span>{item.kind === "personal" ? "Personal" : item.name}</span>
            </button>
          ))}
        </div>
      ) : null}
      <button type="button" className="search" onClick={onSearch}>
        <Icon name="search" size={14} />
        <span>Search workspace</span>
        <span style={{ marginLeft: "auto" }}>
          <kbd>⌘ K</kbd>
        </span>
      </button>
      <div className="mobile-nav">
        <Nav icon="board" label="Board" active={selection.type === "board"} onClick={() => onSelect({ type: "board" })} />
        <Nav icon="rooms" label="Rooms" active={selection.type === "rooms" || selection.type === "room"} onClick={() => onSelect({ type: "rooms" })} />
        <Nav icon="agents" label="Agents" active={selection.type === "agents"} onClick={() => onSelect({ type: "agents" })} />
        <Nav icon="saved" label="Saved" active={selection.type === "saved"} onClick={() => onSelect({ type: "saved" })} />
        <Nav icon="settings" label="Settings" active={selection.type === "settings" || selection.type === "board-settings"} onClick={() => onSelect({ type: "settings" })} />
      </div>
      <div className="side-scroll">
        <div className="section" style={{ marginTop: 0 }}>
          Projects
          <button type="button" aria-label="New board" onClick={onNewBoard} style={{ background: "none", border: 0, color: "inherit", cursor: "pointer" }}>
            <Icon name="plus" />
          </button>
        </div>
        {projects.map((item, index) => (
          <button
            key={item.id}
            type="button"
            className={`nav project ${project?.id === item.id ? "selected" : ""}`}
            onClick={() => onSelectProject(item.id)}
          >
            <span className="pdot">
              <i style={{ background: PROJECT_COLORS[index % PROJECT_COLORS.length] }} />
            </span>
            <span className="grow" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
              {item.name}
            </span>
            {project?.id === item.id ? (
              <span className="end">
                <Icon name="check" size={12} style={{ color: "#d6ff4a" }} />
              </span>
            ) : null}
          </button>
        ))}
        <div className="divider" />
        <div style={{ height: 10 }} />
        <div className="desktop-nav">
        <Nav icon="board" label="Board" active={selection.type === "board"} onClick={() => onSelect({ type: "board" })} />
        <Nav
          icon="rooms"
          label="Rooms"
          active={selection.type === "rooms" || selection.type === "room"}
          end={String(channels.length + cardRooms.length)}
          count
          onClick={() => onSelect({ type: "rooms" })}
        />
        <Nav icon="agents" label="Agents" active={selection.type === "agents"} end={String(agents.length)} onClick={() => onSelect({ type: "agents" })} />
        <Nav icon="saved" label="Saved" active={selection.type === "saved"} onClick={() => onSelect({ type: "saved" })} />
        <Nav icon="settings" label="Settings" active={selection.type === "settings" || selection.type === "board-settings"} onClick={() => onSelect({ type: "settings" })} />
        </div>
        <div className="section">
          Channels
          <button type="button" aria-label="New channel" onClick={() => setChannelForm((value) => !value)} style={{ background: "none", border: 0, color: "inherit", cursor: "pointer" }}>
            <Icon name="plus" />
          </button>
        </div>
        {channels.map((room) => (
          <RoomNav
            key={room.id}
            label={room.title.replace(/^#/, "")}
            hash
            active={selection.type === "room" && selection.roomId === room.id}
            onSelect={() => onSelect({ type: "room", roomId: room.id, kind: "channel" })}
            onDelete={() => onDeleteRoom(room.id)}
          />
        ))}
        {channelForm ? <RoomForm kind="channel" onCreate={onCreateRoom} onDone={() => setChannelForm(false)} /> : null}
        <div className="section">
          Card Rooms
          <button type="button" aria-label="New card room" onClick={onNewCard} style={{ background: "none", border: 0, color: "inherit", cursor: "pointer" }}>
            <Icon name="plus" />
          </button>
        </div>
        {cardRooms.slice(-6).reverse().map((room) => (
          <button
            key={room.id}
            type="button"
            className={`nav roomlink ${selection.type === "card" && selection.cardId === room.cardId ? "active" : ""}`}
            onClick={() => room.cardId && onSelect({ type: "card", cardId: room.cardId })}
          >
            <Icon name="branch" />
            <span className="grow" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
              {room.title}
            </span>
          </button>
        ))}
        <div className="section">
          Direct Messages
          <button type="button" aria-label="New DM" onClick={onNewDm} style={{ background: "none", border: 0, color: "inherit", cursor: "pointer" }}>
            <Icon name="plus" />
          </button>
        </div>
        {dms.map((room) => {
          const agent = room.dmPeerKind === "agent" ? agents.find((item) => item.id === room.dmPeerId) ?? matchDmAgent(room.title, agents) : null;
          const role = agent ? roles.find((item) => item.agentId === agent.id) : undefined;
          const label = room.dmPeerName ?? room.title;
          return (
            <button
              key={room.id}
              type="button"
              className={`nav ${selection.type === "room" && selection.roomId === room.id ? "active" : ""}`}
              onClick={() => onSelect({ type: "room", roomId: room.id, kind: "dm" })}
            >
              <AgentAvatar
                name={label}
                avatarUrl={room.dmPeerAvatarUrl ?? agent?.avatarUrl}
                handle={room.dmPeerHandle ?? agent?.handle}
                role={role?.role}
                human={room.dmPeerKind === "user"}
                size={19}
              />
              <span>{label}</span>
              {role?.role ? <span className="end">{role.role}</span> : <span className="end"><i className="dot" style={{ width: 5, height: 5 }} /></span>}
            </button>
          );
        })}
      </div>
      <div className="sidebottom">
        <button
          type="button"
          className="runner"
          onClick={() => onSelect({ type: "settings", runners: true })}
          title={runner ? computerName : "Runner offline"}
          aria-label={runner ? `Runner online on ${computerName}` : "Runner offline"}
        >
          <div className="runner-top">
            <i className={runnerOnline ? "pulse" : "dot"} style={runnerOnline ? undefined : { background: "#91988f" }} />
            <span className="runner-status">{runnerOnline ? "Runner online" : "Runner offline"}</span>
          </div>
          {runner ? (
            <div className="runner-host" title={computerName}>
              {computerName}
            </div>
          ) : (
            <div className="runner-host muted">Connect in Settings</div>
          )}
          <div className="runner-tools">
            {tools.length > 0 ? (
              tools.map((name) => (
                <span key={name} className="cli">
                  {name}
                </span>
              ))
            ) : (
              <span className="cli">{runnerOnline ? "no tools" : "offline"}</span>
            )}
          </div>
        </button>
        <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, padding: "0 4px" }}>
          <span className="muted" style={{ fontSize: 11 }}>
            {user.displayName}
          </span>
          {authMode === "local" && user.id === "local" ? (
            <button type="button" onClick={onLogin} className="muted" style={{ background: "none", border: 0, cursor: "pointer", fontSize: 11 }}>
              Sign in
            </button>
          ) : (
            <button type="button" onClick={onLogout} className="muted" style={{ background: "none", border: 0, cursor: "pointer", fontSize: 11 }}>
              Log out
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}

function Nav({
  icon,
  label,
  active,
  end,
  count,
  onClick,
}: {
  icon: string;
  label: string;
  active: boolean;
  end?: string;
  count?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className={`nav ${active ? "active" : ""}`} onClick={onClick}>
      <Icon name={icon} />
      <span>{label}</span>
      {end ? <span className={`end ${count ? "count" : ""}`}>{end}</span> : null}
    </button>
  );
}

function RoomNav({
  label,
  hash,
  active,
  onSelect,
  onDelete,
}: {
  label: string;
  hash?: boolean;
  active: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  return (
    <div className={`nav ${active ? "active" : ""}`} style={{ paddingRight: 4 }}>
      <button type="button" onClick={onSelect} style={{ display: "flex", alignItems: "center", gap: 9, flex: 1, minWidth: 0, background: "none", border: 0, color: "inherit", cursor: "pointer" }}>
        {hash ? <span className="hash">#</span> : null}
        <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{label}</span>
      </button>
      <button
        type="button"
        aria-label={`Delete ${label}`}
        onClick={() => {
          if (window.confirm(`Delete room "${label}"? This removes its messages.`)) onDelete();
        }}
        style={{ background: "none", border: 0, color: "#91988f", cursor: "pointer" }}
      >
        ×
      </button>
    </div>
  );
}

function matchDmAgent(title: string, agents: AgentProfile[]): AgentProfile | null {
  const needle = title.trim().replace(/^@/, "").toLowerCase();
  return agents.find((agent) => agent.handle === needle || agent.name.toLowerCase() === needle) ?? null;
}

function RoomForm({
  kind,
  onCreate,
  onDone,
}: {
  kind: "channel" | "dm";
  onCreate: (kind: "channel" | "dm", title: string, workingDir?: string) => Promise<void>;
  onDone: () => void;
}) {
  const [title, setTitle] = useState("");
  const [workingDir, setWorkingDir] = useState("");
  return (
    <form
      style={{ padding: "4px 8px", display: "grid", gap: 4 }}
      onSubmit={(event) => {
        event.preventDefault();
        const next = title.trim();
        if (!next) return;
        void onCreate(kind, next, workingDir).then(onDone);
      }}
    >
      <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={kind === "channel" ? "Channel name" : "DM name"} aria-label={kind === "channel" ? "New channel" : "New DM"} style={{ border: "1px solid var(--line)", background: "#11161a", borderRadius: 4, padding: "4px 6px" }} />
      <input value={workingDir} onChange={(event) => setWorkingDir(event.target.value)} placeholder="Your folder on this computer (optional)" aria-label="Your folder on this computer" style={{ border: "1px solid var(--line)", background: "#11161a", borderRadius: 4, padding: "4px 6px" }} />
      <button type="submit" className="btn primary" style={{ height: 26 }}>
        Create
      </button>
    </form>
  );
}
