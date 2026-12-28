import { useEffect, useState } from "react";
import { api, type SavedMessage } from "../api";
import { MarkdownBody } from "./MarkdownBody";

export function SavedView({
  onJump,
}: {
  onJump: (item: SavedMessage) => void;
}) {
  const [items, setItems] = useState<SavedMessage[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setItems(await api<SavedMessage[]>("/api/saved-messages"));
  }

  useEffect(() => {
    void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load saved messages"));
  }, []);

  return (
    <section className="flex h-full min-h-0 flex-col">
      <header className="border-b border-line px-5 py-4">
        <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-muted">Library</div>
        <h1 className="text-xl font-semibold tracking-tight">Saved messages</h1>
      </header>
      {error ? <p className="px-5 py-2 text-sm text-deny">{error}</p> : null}
      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-4">
        {items.length === 0 ? <p className="text-sm text-muted">No saved messages in this workspace.</p> : null}
        {items.map((item) => (
          <article key={item.id} className="rounded-xl border border-line bg-panel px-4 py-3">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-sm font-medium">{item.authorName}</span>
              <span className="font-mono text-[11px] text-muted">{item.roomName}</span>
              <time className="font-mono text-[11px] text-muted">{new Date(item.createdAt).toLocaleString()}</time>
            </div>
            <div className="mt-2 max-h-28 overflow-hidden">
              {item.body ? <MarkdownBody body={item.body} /> : <p className="text-sm text-muted">Attachment</p>}
            </div>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => onJump(item)} className="rounded-md border border-line px-2 py-1 text-xs hover:border-muted">
                Jump to room
              </button>
              <button
                type="button"
                onClick={() => {
                  void api(`/api/messages/${item.messageId}/save`, { method: "DELETE" })
                    .then(load)
                    .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not unsave"));
                }}
                className="rounded-md px-2 py-1 text-xs text-muted hover:text-paper"
              >
                Unsave
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
