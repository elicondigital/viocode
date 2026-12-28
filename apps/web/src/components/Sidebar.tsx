import { useState } from "react";
import type { Organization, Project, Room, UserAccount } from "../api";

export type Selection =
  | { type: "board" }
  | { type: "card"; cardId: string }
  | { type: "room"; roomId: string; kind: "channel" | "dm" }
  | { type: "settings" }
  | { type: "agents" };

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
}: SidebarProps) {
  return (
    <aside className="flex max-h-[28vh] flex-col overflow-hidden border-b border-line bg-panel md:h-full md:max-h-none md:border-r md:border-b-0">
      <div className="flex items-center gap-2 px-4 py-4">
        <span className="inline-block h-3 w-3 rotate-45 bg-signal" aria-hidden="true" />
        <div>
          <div className="text-sm font-semibold tracking-tight">Viocode</div>
          <div className="hidden font-mono text-[11px] text-muted md:block">viocode.elicon.io</div>
        </div>
      </div>
      <div className="px-3 pb-3">
        <label className="block font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
          Workspace
          <select
            value={organization?.id ?? ""}
            onChange={(event) => onSwitchOrganization(event.target.value)}
            aria-label="Workspace"
            className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 text-sm text-paper"
          >
            {organizations.map((item) => (
              <option key={item.id} value={item.id}>
                {item.kind === "personal" ? "Personal" : item.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="px-4 pb-3 font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
        {project?.name ?? "No project"}
      </div>
      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <NavButton active={selection.type === "board"} onClick={() => onSelect({ type: "board" })}>
          Boards
        </NavButton>
        <NavButton active={selection.type === "agents"} onClick={() => onSelect({ type: "agents" })}>
          Agents
        </NavButton>
        <NavButton active={selection.type === "settings"} onClick={() => onSelect({ type: "settings" })}>
          Settings
        </NavButton>
        <Section label="Boards" />
        {projects.map((item) => (
          <NavButton key={item.id} active={project?.id === item.id && selection.type === "board"} onClick={() => onSelectProject(item.id)}>
            {item.name}
          </NavButton>
        ))}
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
        {dms.map((room) => (
          <RoomRow
            key={room.id}
            room={room}
            active={selection.type === "room" && selection.roomId === room.id}
            onSelect={() => onSelect({ type: "room", roomId: room.id, kind: "dm" })}
            onDelete={() => onDeleteRoom(room.id)}
          />
        ))}
        <RoomForm kind="dm" onCreate={onCreateRoom} />
      </nav>
      <div className="border-t border-line px-4 py-3">
        <div className="truncate text-sm">{user.displayName}</div>
        <div className="truncate font-mono text-[11px] text-muted">@{user.handle}</div>
        <div className="mt-2 flex gap-2">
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

function Section({ label }: { label: string }) {
  return <div className="px-2 pt-4 pb-1 font-mono text-[10px] uppercase tracking-[0.16em] text-muted">{label}</div>;
}

function NavButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`block w-full rounded px-2 py-1.5 text-left text-sm ${
        active ? "bg-panel-2 text-paper" : "text-muted hover:bg-panel-2 hover:text-paper"
      }`}
    >
      {children}
    </button>
  );
}

function RoomRow({
  room,
  active,
  onSelect,
  onDelete,
}: {
  room: Room;
  active: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  return (
    <div className={`flex items-center gap-1 rounded ${active ? "bg-panel-2" : ""}`}>
      <button type="button" onClick={onSelect} className={`min-w-0 flex-1 truncate px-2 py-1.5 text-left text-sm ${active ? "text-paper" : "text-muted hover:text-paper"}`}>
        {room.title}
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
