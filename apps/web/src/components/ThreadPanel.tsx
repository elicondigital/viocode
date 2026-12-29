import { useEffect, useRef, useState } from "react";
import { api, type AgentProfile, type Message, type ProjectAgentRole, type ThreadPayload } from "../api";
import { AgentActivity, type LiveAgent } from "./AgentActivity";
import { Composer } from "./Composer";
import { MessageItem } from "./MessageItem";

export function ThreadPanel({
  roomId,
  messageId,
  liveTick,
  agents,
  profiles = [],
  roles = [],
  onOpenCard,
  hideMention = false,
  onClose,
}: {
  roomId: string;
  messageId: string;
  liveTick: number;
  agents: LiveAgent[];
  profiles?: AgentProfile[];
  roles?: ProjectAgentRole[];
  onOpenCard?: (cardId: string) => void;
  hideMention?: boolean;
  onClose: () => void;
}) {
  const [parent, setParent] = useState<Message | null>(null);
  const [replies, setReplies] = useState<Message[]>([]);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);

  async function load() {
    const thread = await api<ThreadPayload>(`/api/messages/${messageId}/thread`);
    setParent(thread.parent);
    setReplies(thread.replies);
  }

  useEffect(() => {
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load the thread"));
  }, [messageId, liveTick]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [replies, agents]);

  function patch(next: Message) {
    if (parent?.id === next.id) setParent(next);
    setReplies((current) => current.map((item) => (item.id === next.id ? { ...item, ...next } : item)));
  }

  return (
    <aside className="detailspane" style={{ width: "min(380px, 100%)" }}>
      <div className="reviewhead">
        <div className="rtabs">
          <span className="rtab active">Thread</span>
        </div>
        <button type="button" onClick={onClose} className="btn details" style={{ marginLeft: "auto" }}>
          Close
        </button>
      </div>
      <div ref={scroller} className="min-h-0 flex-1 space-y-3 overflow-auto px-3 py-3">
        {error ? <p className="text-xs text-deny">{error}</p> : null}
        {parent ? (
          <MessageItem
            message={parent}
            avatarUrl={profiles.find((item) => item.id === parent.authorId)?.avatarUrl}
            role={roles.find((item) => item.agentId === parent.authorId)?.role}
            onChanged={patch}
            onOpenCard={onOpenCard}
          />
        ) : (
          <p className="text-sm text-muted">Loading thread.</p>
        )}
        {replies.map((reply) => (
          <MessageItem
            key={reply.id}
            message={reply}
            avatarUrl={profiles.find((item) => item.id === reply.authorId)?.avatarUrl}
            role={roles.find((item) => item.agentId === reply.authorId)?.role}
            onChanged={patch}
            onOpenCard={onOpenCard}
          />
        ))}
        {agents.map((agent) => (
          <AgentActivity key={agent.runId} agent={agent} />
        ))}
      </div>
      <Composer
        roomId={roomId}
        placeholder={hideMention ? "Reply in thread" : "Reply in thread. Mention @mock to invoke an agent."}
        hideMention={hideMention}
        submitLabel="Reply"
        onSend={async (body, attachmentIds) => {
          const reply = await api<Message>(`/api/rooms/${roomId}/messages`, {
            method: "POST",
            body: JSON.stringify({ body, parentMessageId: parent?.id ?? messageId, attachmentIds }),
          });
          setReplies((current) => (current.some((item) => item.id === reply.id) ? current : [...current, reply]));
        }}
      />
    </aside>
  );
}
