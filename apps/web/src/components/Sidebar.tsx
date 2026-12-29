import { useEffect, useMemo, useState } from "react";
import {
  api,
  type AgentProfile,
  type ConnectedRunnerInfo,
  type Organization,
  type Project,
  type ProjectAgentRole,
  type ProjectGroup,
  type Room,
  type UserAccount,
} from "../api";
import { deleteBoardConfirmMessage } from "../board-actions";
import { visibleSidebarCardRooms } from "../card-rooms";
import { groupProjects, readCollapsedGroupIds, writeCollapsedGroupIds } from "../project-groups";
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
  groups: ProjectGroup[];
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
  onCreateGroup: (name: string) => Promise<void>;
  onRenameGroup: (groupId: string, name: string) => Promise<void>;
  onDeleteGroup: (groupId: string) => Promise<void>;
  onMoveProject: (projectId: string, groupId: string | null) => Promise<void>;
  onRenameProject: (projectId: string, name: string) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
  canDeleteBoards?: boolean;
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
  groups,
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
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onMoveProject,
  onRenameProject,
  onDeleteProject,
  canDeleteBoards = false,
  onLogout,
  onLogin,
  onSearch,
  runnerOnline = false,
}: SidebarProps) {
  const [roles, setRoles] = useState<ProjectAgentRole[]>([]);
  const [orgOpen, setOrgOpen] = useState(false);
  const [channelForm, setChannelForm] = useState(false);
  const [groupForm, setGroupForm] = useState(false);
  const [collapsedIds, setCollapsedIds] = useState<string[]>([]);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [menu, setMenu] = useState<
    | { kind: "project"; project: Project }
    | { kind: "group"; group: ProjectGroup }
    | null
  >(null);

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

  useEffect(() => {
    if (!organization) {
      setCollapsedIds([]);
      return;
    }
    setCollapsedIds(readCollapsedGroupIds(user.id, organization.id));
  }, [organization?.id, user.id]);

  const orgName = organization?.kind === "personal" ? organization.name || "Personal" : organization?.name ?? "Workspace";
  const orgLetter = orgName.trim().slice(0, 1).toUpperCase() || "V";
  const tools = runner ? (["claude", "codex", "opencode", "git"] as const).filter((name) => runner.clis[name]) : [];
  const computerName = runner?.hostname || runner?.name || "";
  const grouped = useMemo(() => groupProjects(projects, groups), [groups, projects]);
  const colorById = useMemo(() => {
    const colors = new Map<string, string>();
    projects.forEach((item, index) => colors.set(item.id, PROJECT_COLORS[index % PROJECT_COLORS.length]!));
    return colors;
  }, [projects]);

  function toggleGroup(groupId: string) {
    if (!organization) return;
    setCollapsedIds((current) => {
      const next = current.includes(groupId) ? current.filter((id) => id !== groupId) : [...current, groupId];
      writeCollapsedGroupIds(user.id, organization.id, next);
      return next;
    });
  }

  function renderProject(item: Project) {
    const color = colorById.get(item.id) ?? PROJECT_COLORS[0]!;
    if (renamingProjectId === item.id) {
      return (
        <GroupForm
          key={item.id}
          initial={item.name}
          submitLabel="Rename"
          placeholder="Board name"
          ariaLabel="Board name"
          onCreate={(name) => onRenameProject(item.id, name)}
          onDone={() => setRenamingProjectId(null)}
        />
      );
    }
    return (
      <ProjectNav
        key={item.id}
        project={item}
        color={color}
        selected={project?.id === item.id}
        onSelect={() => onSelectProject(item.id)}
        onMenu={() => setMenu({ kind: "project", project: item })}
      />
    );
  }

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
          <div className="section-actions">
            <button type="button" aria-label="New group" onClick={() => setGroupForm((value) => !value)}>
              <Icon name="folder" />
            </button>
            <button type="button" aria-label="New board" onClick={onNewBoard}>
              <Icon name="plus" />
            </button>
          </div>
        </div>
        {groupForm ? (
          <GroupForm
            onCreate={onCreateGroup}
            onDone={() => setGroupForm(false)}
          />
        ) : null}
        {groups.length === 0
          ? projects.map((item) => renderProject(item))
          : (
            <>
              {grouped.groups.map(({ group, projects: members }) => {
                const collapsed = collapsedIds.includes(group.id);
                return (
                  <div key={group.id} className="project-group">
                    {renamingId === group.id ? (
                      <GroupForm
                        initial={group.name}
                        submitLabel="Rename"
                        onCreate={(name) => onRenameGroup(group.id, name)}
                        onDone={() => setRenamingId(null)}
                      />
                    ) : (
                      <div className="project-group-head">
                        <button
                          type="button"
                          className="project-group-toggle"
                          aria-expanded={!collapsed}
                          onClick={() => toggleGroup(group.id)}
                        >
                          <Icon name="down" />
                          <span className="grow">{group.name}</span>
                          <span className="project-group-count">{members.length}</span>
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Group actions for ${group.name}`}
                          onClick={() => setMenu({ kind: "group", group })}
                        >
                          <Icon name="more" size={14} />
                        </button>
                      </div>
                    )}
                    {collapsed ? null : members.map((item) => renderProject(item))}
                  </div>
                );
              })}
              {grouped.ungrouped.length > 0 ? (
                <div className="project-group">
                  <div className="project-group-head">
                    <div className="project-group-toggle" style={{ cursor: "default" }}>
                      <span className="grow">Ungrouped</span>
                      <span className="project-group-count">{grouped.ungrouped.length}</span>
                    </div>
                  </div>
                  {grouped.ungrouped.map((item) => renderProject(item))}
                </div>
              ) : null}
            </>
          )}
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
        {visibleSidebarCardRooms(cardRooms, selection.type === "card" ? selection.cardId : null).map((room) => (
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
          {runner && (runner.needsUpgrade || runner.canSelfUpdate === false) ? (
            <div className="runner-host muted">Reinstall to update this runner</div>
          ) : runner?.version ? (
            <div className="runner-host muted">Version {runner.version}</div>
          ) : null}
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
      {menu ? (
        <div
          className="overlay"
          onClick={() => setMenu(null)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setMenu(null);
          }}
        >
          <div
            className="palette"
            role="dialog"
            aria-label={menu.kind === "project" ? `Board actions for ${menu.project.name}` : `Group ${menu.group.name}`}
            onClick={(event) => event.stopPropagation()}
          >
            {menu.kind === "project" ? (
              <>
                <p className="muted" style={{ padding: "12px 14px 6px" }}>
                  {menu.project.name}
                </p>
                <button
                  type="button"
                  autoFocus
                  onClick={() => {
                    setRenamingProjectId(menu.project.id);
                    setMenu(null);
                  }}
                >
                  Rename
                </button>
                {groups.length > 0 ? (
                  <>
                    <p className="muted" style={{ padding: "12px 14px 6px" }}>
                      Move to group
                    </p>
                    <button
                      type="button"
                      className={!menu.project.groupId ? "active" : ""}
                      onClick={() => {
                        void onMoveProject(menu.project.id, null).then(() => setMenu(null));
                      }}
                    >
                      Ungrouped
                    </button>
                    {groups.map((group) => (
                      <button
                        key={group.id}
                        type="button"
                        className={menu.project.groupId === group.id ? "active" : ""}
                        onClick={() => {
                          void onMoveProject(menu.project.id, group.id).then(() => setMenu(null));
                        }}
                      >
                        {group.name}
                      </button>
                    ))}
                  </>
                ) : null}
                {canDeleteBoards ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(deleteBoardConfirmMessage(menu.project.name))) {
                        void onDeleteProject(menu.project.id)
                          .then(() => setMenu(null))
                          .catch((reason: unknown) => {
                            window.alert(reason instanceof Error ? reason.message : "Could not delete the board");
                          });
                      }
                    }}
                  >
                    Delete
                  </button>
                ) : null}
              </>
            ) : (
              <>
                <p className="muted" style={{ padding: "12px 14px 6px" }}>
                  {menu.group.name}
                </p>
                <button
                  type="button"
                  autoFocus
                  onClick={() => {
                    setRenamingId(menu.group.id);
                    setMenu(null);
                  }}
                >
                  Rename group
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm(`Delete group "${menu.group.name}"? Projects in it stay in the workspace and become ungrouped.`)) {
                      void onDeleteGroup(menu.group.id).then(() => setMenu(null));
                    }
                  }}
                >
                  Delete group
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}
    </aside>
  );
}

function ProjectNav({
  project,
  color,
  selected,
  onSelect,
  onMenu,
}: {
  project: Project;
  color: string;
  selected: boolean;
  onSelect: () => void;
  onMenu: () => void;
}) {
  return (
    <div className={`nav project ${selected ? "selected" : ""}`}>
      <button type="button" className="project-select" onClick={onSelect}>
        <span className="pdot">
          <i style={{ background: color }} />
        </span>
        <span className="grow" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
          {project.name}
        </span>
        {selected ? (
          <span className="end">
            <Icon name="check" size={12} style={{ color: "#d6ff4a" }} />
          </span>
        ) : null}
      </button>
      <button type="button" className="icon-btn" aria-label={`Board actions for ${project.name}`} onClick={onMenu}>
        <Icon name="more" size={14} />
      </button>
    </div>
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

function GroupForm({
  initial = "",
  submitLabel = "Create",
  placeholder = "Group name",
  ariaLabel = "Group name",
  onCreate,
  onDone,
}: {
  initial?: string;
  submitLabel?: string;
  placeholder?: string;
  ariaLabel?: string;
  onCreate: (name: string) => Promise<void>;
  onDone: () => void;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="group-form"
      onSubmit={(event) => {
        event.preventDefault();
        const next = name.trim();
        if (!next) return;
        void onCreate(next)
          .then(onDone)
          .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save"));
      }}
    >
      <input
        autoFocus
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
      />
      {error ? <p className="muted" style={{ color: "var(--deny)", margin: 0 }}>{error}</p> : null}
      <button type="submit" className="btn primary" style={{ height: 26 }}>
        {submitLabel}
      </button>
    </form>
  );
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
