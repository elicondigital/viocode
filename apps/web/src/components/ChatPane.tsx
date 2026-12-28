import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { api, roomSocket, type Message, type SocketPayload } from "../api";

export function ChatPane({ roomId, onActivity }: { roomId: string; onActivity?: () => void }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState("");
  const [agentLabel, setAgentLabel] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const onActivityRef = useRef(onActivity);
  onActivityRef.current = onActivity;

  useEffect(() => {
    let cancelled = false;
    setMessages([]);
    setStreaming("");
    api<Message[]>(`/api/rooms/${roomId}/messages`)
      .then((rows) => {
        if (!cancelled) setMessages(rows);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load messages");
      });
    return () => {
      cancelled = true;
    };
  }, [roomId]);

  useEffect(() => {
    const close = roomSocket(
      roomId,
      (payload) => {
        applyPayload(payload, setMessages, setStreaming, setAgentLabel);
        if (payload.type === "message" && payload.message.authorType !== "human") onActivityRef.current?.();
        if (payload.type === "agent" && (payload.event.type === "done" || payload.event.type === "error")) {
          onActivityRef.current?.();
        }
      },
      setLive,
    );
    return close;
  }, [roomId]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages, streaming]);

  async function send() {
    const body = draft.trim();
    if (!body) return;
    setDraft("");
    setError(null);
    try {
      const message = await api<Message>(`/api/rooms/${roomId}/messages`, {
        method: "POST",
        body: JSON.stringify({ body }),
      });
      setMessages((current) => (current.some((item) => item.id === message.id) ? current : [...current, message]));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not send");
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className="min-h-0 flex-1 space-y-4 overflow-auto px-5 py-4">
        {messages.length === 0 && !streaming ? <p className="text-sm text-muted">No messages yet.</p> : null}
        {messages.map((message) => (
          <article key={message.id} className={`border-l-2 pl-3 ${borderFor(message.authorType)}`}>
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-medium">{message.authorName}</span>
              <time className="font-mono text-[11px] text-muted">{formatTime(message.createdAt)}</time>
            </div>
            <p className={`mt-1 text-sm leading-relaxed whitespace-pre-wrap ${message.authorType === "system" ? "text-muted" : ""}`}>
              {message.body}
            </p>
          </article>
        ))}
        {streaming ? (
          <article className="border-l-2 border-signal pl-3">
            <div className="text-sm font-medium">{displayAgent(agentLabel)}</div>
            <p className="mt-1 text-sm leading-relaxed whitespace-pre-wrap">{streaming}</p>
          </article>
        ) : null}
      </div>
      <form
        className="border-t border-line p-3"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {error ? <p className="mb-2 text-xs text-deny">{error}</p> : null}
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          rows={3}
          placeholder="Message the room. Mention @mock to stream a local agent."
          aria-label="Message"
          className="w-full resize-none rounded border border-line bg-ink px-3 py-2 text-sm"
        />
        <div className="mt-2 flex items-center justify-between gap-3">
          <p className="font-mono text-[11px] text-muted">
            {live ? "Live" : "Offline"} · @mock @claude @codex @opencode @backend
          </p>
          <button type="submit" className="rounded bg-signal px-3 py-1.5 text-sm font-medium text-ink">
            Send
          </button>
        </div>
      </form>
    </div>
  );
}

function applyPayload(
  payload: SocketPayload,
  setMessages: Dispatch<SetStateAction<Message[]>>,
  setStreaming: Dispatch<SetStateAction<string>>,
  setAgentLabel: Dispatch<SetStateAction<string | null>>,
) {
  if (payload.type === "message") {
    setMessages((current) => (current.some((item) => item.id === payload.message.id) ? current : [...current, payload.message]));
    if (payload.message.authorType !== "human") {
      setStreaming("");
      setAgentLabel(null);
    }
    return;
  }
  if (payload.type !== "agent") return;
  if (payload.event.type === "token") {
    setAgentLabel(payload.adapterId);
    setStreaming((current) => current + (payload.event.text ?? ""));
  }
  if (payload.event.type === "done" || payload.event.type === "error") {
    setStreaming("");
    setAgentLabel(null);
  }
}

function displayAgent(adapterId: string | null): string {
  if (adapterId === "mock") return "Mock";
  if (adapterId === "cli-claude" || adapterId === "claude-code") return "Claude Code";
  if (adapterId === "api-claude") return "Claude API";
  if (adapterId === "cli-codex" || adapterId === "codex") return "Codex";
  if (adapterId === "api-codex" || adapterId === "api-openai") return "OpenAI";
  if (adapterId === "cli-opencode" || adapterId === "opencode") return "OpenCode";
  return adapterId ?? "Agent";
}

function borderFor(authorType: Message["authorType"]): string {
  if (authorType === "agent") return "border-signal";
  if (authorType === "system") return "border-line";
  return "border-info";
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
