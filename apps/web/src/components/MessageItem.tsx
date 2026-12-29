import { useEffect, useState } from "react";
import { api, mediaUrl, type Message } from "../api";
import { AgentAvatar, RolePill, runtimeLabel } from "./AgentAvatar";
import { Icon } from "./icons";
import { MarkdownBody } from "./MarkdownBody";

const EMOJIS = ["👍", "🚀", "❤️", "👀", "🎉", "🔥", "✅", "😂"];
const CARD_BADGE = /\[([^\]]+)\]\(viocode:\/\/card\/([A-Za-z0-9_]+)\)/g;
const MEMORY = /Saved to (Collective Consciousness|Consciousness|Memories)/i;

export function MessageItem({
  message,
  onReply,
  onChanged,
  onOpenCard,
  avatarUrl,
  role,
  handle,
  provider,
}: {
  message: Message;
  onReply?: (message: Message) => void;
  onChanged?: (message: Message) => void;
  onOpenCard?: (cardId: string) => void;
  avatarUrl?: string | null;
  role?: string | null;
  handle?: string | null;
  provider?: string | null;
}) {
  const [picker, setPicker] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const { text, badges } = splitCardBadges(message.body);
  const memory = MEMORY.exec(text);
  const runtime = message.authorType === "agent" ? runtimeLabel(provider, handle ?? message.authorName) : null;

  async function toggleReaction(emoji: string) {
    const result = await api<{ reactions: Message["reactions"] }>(`/api/messages/${message.id}/reactions`, {
      method: "POST",
      body: JSON.stringify({ emoji }),
    });
    onChanged?.({ ...message, reactions: result.reactions });
    setPicker(false);
  }

  async function toggleSave() {
    if (message.saved) {
      await api(`/api/messages/${message.id}/save`, { method: "DELETE" });
      onChanged?.({ ...message, saved: false });
    } else {
      await api(`/api/messages/${message.id}/save`, { method: "POST" });
      onChanged?.({ ...message, saved: true });
    }
  }

  return (
    <article tabIndex={0} className="msg">
      <AgentAvatar
        name={message.authorName}
        avatarUrl={avatarUrl}
        handle={handle}
        role={role}
        size={32}
        human={message.authorType !== "agent"}
      />
      <div className="msgbody">
        <div className="msg-toolbar">
          {onReply ? (
            <ToolbarButton label="Reply" onClick={() => onReply(message)}>
              Reply
            </ToolbarButton>
          ) : null}
          <div className="relative">
            <ToolbarButton label="Add reaction" onClick={() => setPicker((value) => !value)}>
              React
            </ToolbarButton>
            {picker ? (
              <div className="absolute top-7 right-0 z-20 flex gap-1 rounded-md border border-line bg-panel p-1 shadow-xl">
                {EMOJIS.map((emoji) => (
                  <button key={emoji} type="button" className="rounded px-1 text-base hover:bg-panel-2" onClick={() => void toggleReaction(emoji)}>
                    {emoji}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <ToolbarButton label={message.saved ? "Unsave" : "Save"} onClick={() => void toggleSave()}>
            {message.saved ? "Saved" : "Save"}
          </ToolbarButton>
        </div>
        <div className="msghead">
          <b>{message.authorType === "agent" ? `@${handle ?? message.authorName.replace(/^@/, "")}` : message.authorName}</b>
          {runtime ? (
            <span className={`provider ${runtime.cls}`}>
              <Icon name="terminal" />
              {runtime.label}
            </span>
          ) : null}
          {message.authorType === "agent" ? <RolePill role={role} /> : null}
          <time className="time">{formatTime(message.createdAt)}</time>
        </div>
        {text ? <MarkdownBody body={text} muted={message.authorType === "system"} onCardLink={onOpenCard} /> : null}
        {memory ? (
          <div className="memory">
            <Icon name="brain" />
            <span>Memory saved</span>
            <span style={{ color: "#71806c" }}>→</span>
            <b>{memory[1]}</b>
          </div>
        ) : null}
        {badges.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {badges.map((badge) => (
              <button key={`${badge.cardId}-${badge.label}`} type="button" className="card-action-pill" onClick={() => onOpenCard?.(badge.cardId)}>
                {badge.label}
              </button>
            ))}
          </div>
        ) : null}
        {message.attachments.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {message.attachments.map((attachment) =>
              attachment.mimeType.startsWith("image/") ? (
                <button key={attachment.id} type="button" className="overflow-hidden rounded-xl border border-line" onClick={() => setLightbox(mediaUrl(attachment.url))}>
                  <img src={mediaUrl(attachment.url)} alt={attachment.filename} className="max-h-56 max-w-full object-cover" />
                </button>
              ) : (
                <video key={attachment.id} className="max-h-64 max-w-full rounded-xl border border-line bg-ink" src={mediaUrl(attachment.url)} controls playsInline />
              ),
            )}
          </div>
        ) : null}
        {message.reactions.length > 0 || (message.replyCount > 0 && onReply) ? (
          <div className="reactions">
            {message.reactions.map((reaction) => (
              <button key={reaction.emoji} type="button" onClick={() => void toggleReaction(reaction.emoji)} className={`reaction ${reaction.reacted ? "chosen" : ""}`}>
                <span className="emoji">{reaction.emoji}</span> {reaction.count}
              </button>
            ))}
            <button type="button" className="reaction addreact" aria-label="Add reaction" onClick={() => setPicker((value) => !value)}>
              <Icon name="smile" size={13} />
            </button>
            {message.replyCount > 0 && onReply ? (
              <button type="button" className="thread" onClick={() => onReply(message)}>
                <b>
                  {message.replyCount} {message.replyCount === 1 ? "reply" : "replies"}
                </b>
              </button>
            ) : null}
          </div>
        ) : onReply ? (
          <div className="reactions">
            <button type="button" className="reaction addreact" aria-label="Add reaction" onClick={() => setPicker((value) => !value)}>
              <Icon name="smile" size={13} />
            </button>
          </div>
        ) : null}
        {lightbox ? <Lightbox src={lightbox} onClose={() => setLightbox(null)} /> : null}
      </div>
    </article>
  );
}

function Lightbox({ src, onClose }: { src: string; onClose: () => void }) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <button type="button" className="fixed inset-0 z-50 flex items-center justify-center bg-ink/85 p-4" onClick={onClose} aria-label="Close image">
      <img src={src} alt="" className="max-h-[92vh] max-w-[92vw] rounded-xl border border-line object-contain" />
    </button>
  );
}

function ToolbarButton({ label, onClick, children }: { label: string; onClick: () => void; children: string }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-panel-2 hover:text-paper">
      {children}
    </button>
  );
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function splitCardBadges(body: string): { text: string; badges: Array<{ label: string; cardId: string }> } {
  const badges: Array<{ label: string; cardId: string }> = [];
  CARD_BADGE.lastIndex = 0;
  const text = body
    .replace(CARD_BADGE, (_match, label: string, cardId: string) => {
      badges.push({ label, cardId });
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, badges };
}
