import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  api,
  mergeMessagesById,
  roomSocket,
  roomSocketLabel,
  type ActiveAgentRun,
  type AgentProfile,
  type Card,
  type Message,
  type ProjectAgentRole,
  type Room,
  type RoomSocketState,
  type SocketPayload,
} from "../api";
import { AgentActivity, type LiveAgent } from "./AgentActivity";
import { Composer } from "./Composer";
import { MessageItem } from "./MessageItem";
import { ThreadPanel } from "./ThreadPanel";

export function ChatPane({
  roomId,
  onActivity,
  onOpenCard,
  onCardEvent,
  placeholder = "Message the room, or @mention an agent...",
  skipProjectRoles = false,
  hideMention = false,
}: {
  roomId: string;
  onActivity?: () => void;
  onOpenCard?: (cardId: string) => void;
  onCardEvent?: (card: Card) => void;
  placeholder?: string;
  skipProjectRoles?: boolean;
  hideMention?: boolean;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [agents, setAgents] = useState<LiveAgent[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [threadTick, setThreadTick] = useState(0);
  const [live, setLive] = useState<RoomSocketState>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [roles, setRoles] = useState<ProjectAgentRole[]>([]);
  const scroller = useRef<HTMLDivElement | null>(null);
  const onActivityRef = useRef(onActivity);
  onActivityRef.current = onActivity;
  const onCardEventRef = useRef(onCardEvent);
  onCardEventRef.current = onCardEvent;
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;

  useEffect(() => {
    let cancelled = false;
    setMessages([]);
    setAgents([]);
    setThreadId(null);
    api<Message[]>(`/api/rooms/${roomId}/messages`)
      .then((rows) => {
        if (!cancelled) setMessages(rows);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load messages");
      });
    api<ActiveAgentRun[]>(`/api/rooms/${roomId}/agent-runs`)
      .then((rows) => {
        if (!cancelled) setAgents(rows.map(liveAgentFromRun));
      })
      .catch(() => undefined);
    api<AgentProfile[]>("/api/agent-profiles")
      .then((rows) => {
        if (!cancelled) setProfiles(rows);
      })
      .catch(() => undefined);
    if (!skipProjectRoles) {
      api<Room>(`/api/rooms/${roomId}`)
        .then((room) => (room.projectId ? api<ProjectAgentRole[]>(`/api/projects/${room.projectId}/agent-roles`) : []))
        .then((rows) => {
          if (!cancelled) setRoles(rows);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [roomId, skipProjectRoles]);

  useEffect(() => {
    const close = roomSocket(
      roomId,
      (payload) => {
        applyPayload(payload, setMessages, setAgents, threadIdRef.current, () => setThreadTick((value) => value + 1));
        if (payload.type === "message" && payload.message.authorType !== "human") onActivityRef.current?.();
        if (payload.type === "agent" && (payload.event.type === "status" || payload.event.type === "done" || payload.event.type === "error")) {
          onActivityRef.current?.();
        }
        if (payload.type === "card") {
          onCardEventRef.current?.(payload.card);
          onActivityRef.current?.();
        }
      },
      setLive,
      ({ reconnected }) => {
        if (!reconnected) return;
        void Promise.all([
          api<Message[]>(`/api/rooms/${roomId}/messages`),
          api<ActiveAgentRun[]>(`/api/rooms/${roomId}/agent-runs`),
        ])
          .then(([rows, runs]) => {
            setMessages((current) => mergeMessagesById(current, rows));
            setAgents(runs.map(liveAgentFromRun));
            setThreadTick((value) => value + 1);
            onActivityRef.current?.();
          })
          .catch(() => undefined);
      },
    );
    return close;
  }, [roomId]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages, agents]);

  function patchMessage(next: Message) {
    setMessages((current) => current.map((item) => (item.id === next.id ? { ...item, ...next } : item)));
  }

  const roomAgents = agents.filter((agent) => !agent.parentMessageId).map((agent) => decorateLiveAgent(agent, profiles, roles));

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div ref={scroller} className="chat">
          {messages.length === 0 && roomAgents.length === 0 ? <p className="muted">No messages yet.</p> : null}
          {messages.length > 0 ? (
            <div className="day">
              <span />
              Today
              <span />
            </div>
          ) : null}
          {messages.map((message) => {
            const profile = profiles.find((item) => item.id === message.authorId) ?? profiles.find((item) => item.handle === message.authorName.replace(/^@/, ""));
            const role = roles.find((item) => item.agentId === (profile?.id ?? message.authorId));
            return (
              <MessageItem
                key={message.id}
                message={message}
                avatarUrl={profile?.avatarUrl}
                role={role?.role}
                handle={profile?.handle}
                provider={profile?.provider}
                onReply={(item) => setThreadId(item.parentMessageId ?? item.id)}
                onChanged={patchMessage}
                onOpenCard={onOpenCard}
              />
            );
          })}
          {roomAgents.map((agent) => (
            <AgentActivity key={agent.runId} agent={{ ...agent, provider: profiles.find((item) => item.handle === agent.handle)?.provider }} />
          ))}
        </div>
        {error ? <p className="px-4 text-xs text-deny">{error}</p> : null}
        <Composer
          roomId={roomId}
          placeholder={placeholder}
          hideMention={hideMention}
          onSend={async (body, attachmentIds) => {
            const message = await api<Message>(`/api/rooms/${roomId}/messages`, {
              method: "POST",
              body: JSON.stringify({ body, attachmentIds }),
            });
            setMessages((current) => (current.some((item) => item.id === message.id) ? current : [...current, message]));
          }}
        />
        <p className="px-4 pb-2 font-mono text-[11px] text-muted">{roomSocketLabel(live)}</p>
      </div>
      {threadId ? (
        <div className="absolute inset-0 z-30 flex justify-end bg-ink/50">
          <ThreadPanel
            roomId={roomId}
            messageId={threadId}
            liveTick={threadTick}
            agents={agents.filter((agent) => agent.parentMessageId === threadId).map((agent) => decorateLiveAgent(agent, profiles, roles))}
            profiles={profiles}
            roles={roles}
            onOpenCard={onOpenCard}
            hideMention={hideMention}
            onClose={() => setThreadId(null)}
          />
        </div>
      ) : null}
    </div>
  );
}

function applyPayload(
  payload: SocketPayload,
  setMessages: Dispatch<SetStateAction<Message[]>>,
  setAgents: Dispatch<SetStateAction<LiveAgent[]>>,
  threadId: string | null,
  bumpThread: () => void,
) {
  if (payload.type === "reaction") {
    setMessages((current) =>
      current.map((item) => (item.id === payload.messageId ? { ...item, reactions: payload.reactions } : item)),
    );
    bumpThread();
    return;
  }
  if (payload.type === "message") {
    const incoming = payload.message;
    if (incoming.parentMessageId) {
      setMessages((current) =>
        current.map((item) =>
          item.id === incoming.parentMessageId ? { ...item, replyCount: item.replyCount + (currentHas(current, incoming.id) ? 0 : 1) } : item,
        ),
      );
      if (threadId && (threadId === incoming.parentMessageId || threadId === incoming.id)) bumpThread();
    } else {
      setMessages((current) => (current.some((item) => item.id === incoming.id) ? current : [...current, incoming]));
    }
    if (incoming.authorType !== "human") {
      setAgents((current) => current.filter((agent) => agent.runId !== incoming.agentRunId));
    }
    return;
  }
  if (payload.type !== "agent") return;
  const handle = payload.handle ?? payload.adapterId;
  const name = payload.name ?? payload.adapterId;
  const parentMessageId = payload.parentMessageId ?? null;
  if (payload.event.type === "status" && (payload.event.status === "running" || payload.event.status === "queued")) {
    const phase = payload.event.status === "queued" ? "queued" : "thinking";
    setAgents((current) => {
      const existing = current.find((agent) => agent.runId === payload.runId);
      if (!existing) {
        return [
          ...current,
          {
            runId: payload.runId,
            handle,
            name,
            phase,
            text: "",
            parentMessageId,
            startedAt: payload.event.status === "running" ? new Date().toISOString() : null,
            progress: payload.event.text ?? null,
          },
        ];
      }
      return current.map((agent) =>
        agent.runId === payload.runId
          ? {
              ...agent,
              phase: payload.event.status === "queued" ? "queued" : agent.phase === "writing" ? "writing" : "thinking",
              startedAt: payload.event.status === "running" ? agent.startedAt ?? new Date().toISOString() : agent.startedAt,
              progress: payload.event.text ?? agent.progress,
            }
          : agent,
      );
    });
  }
  if (payload.event.type === "token") {
    setAgents((current) => {
      const existing = current.find((agent) => agent.runId === payload.runId);
      if (!existing) {
        return [...current, { runId: payload.runId, handle, name, phase: "writing", text: payload.event.text ?? "", parentMessageId }];
      }
      return current.map((agent) =>
        agent.runId === payload.runId ? { ...agent, phase: "writing", text: agent.text + (payload.event.text ?? "") } : agent,
      );
    });
  }
  if (payload.event.type === "done" || payload.event.type === "error") {
    setAgents((current) => current.filter((agent) => agent.runId !== payload.runId));
  }
  if (parentMessageId && threadId === parentMessageId) bumpThread();
}

function currentHas(messages: Message[], id: string): boolean {
  return messages.some((item) => item.id === id);
}

function decorateLiveAgent(agent: LiveAgent, profiles: AgentProfile[], roles: ProjectAgentRole[]): LiveAgent {
  const profile = profiles.find((item) => item.handle === agent.handle);
  const role = profile ? roles.find((item) => item.agentId === profile.id) : undefined;
  return { ...agent, avatarUrl: profile?.avatarUrl ?? null, role: role?.role ?? null };
}

function liveAgentFromRun(run: ActiveAgentRun): LiveAgent {
  return {
    runId: run.id,
    handle: run.handle,
    name: run.name,
    phase: run.status === "queued" ? "queued" : "thinking",
    text: "",
    parentMessageId: run.parentMessageId,
    startedAt: run.startedAt,
    progress: run.progress,
  };
}
