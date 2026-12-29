import { useEffect, useState } from "react";
import { api, type Card, type WorkflowColumn } from "../api";
import { Icon } from "./icons";
import { MarkdownBody } from "./MarkdownBody";

export function CardDetailsPanel({
  card,
  columns,
  onClose,
  onCard,
}: {
  card: Card;
  columns: WorkflowColumn[];
  onClose: () => void;
  onCard: (card: Card) => void;
}) {
  const [error, setError] = useState<string | null>(null);

  return (
    <aside className="detailspane">
      <div className="reviewhead">
        <div className="rtabs">
          <span className="rtab active">
            <Icon name="panel" />
            Card Details
          </span>
        </div>
        <button type="button" onClick={onClose} className="btn details" style={{ marginLeft: "auto" }}>
          Close
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-auto px-4 py-4">
        {error ? <p className="text-xs text-deny">{error}</p> : null}
        <EditableField
          label="Title"
          value={card.title}
          markdown={false}
          onSave={async (title) => {
            const updated = await api<Card>(`/api/cards/${card.id}`, { method: "PATCH", body: JSON.stringify({ title }) });
            onCard(updated);
          }}
          onError={setError}
        />
        <label className="block">
          <span className="section" style={{ margin: 0, padding: 0 }}>
            Status
          </span>
          <select
            value={card.status}
            onChange={(event) => {
              void api<Card>(`/api/cards/${card.id}`, { method: "PATCH", body: JSON.stringify({ status: event.target.value }) })
                .then(onCard)
                .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not update status"));
            }}
            className="mt-1 w-full rounded border border-line bg-ink px-2 py-1.5 text-sm"
          >
            {(columns.length > 0 ? columns : [{ key: card.status, label: card.status }]).map((column) => (
              <option key={column.key} value={column.key}>
                {column.label}
              </option>
            ))}
          </select>
        </label>
        <EditableField
          label="Spec"
          value={card.spec}
          markdown
          placeholder="What should this card accomplish?"
          onSave={async (spec) => {
            const updated = await api<Card>(`/api/cards/${card.id}`, { method: "PATCH", body: JSON.stringify({ spec }) });
            onCard(updated);
          }}
          onError={setError}
        />
        <EditableField
          label="Plan"
          value={card.plan}
          markdown
          placeholder="How will the work be done?"
          onSave={async (plan) => {
            const updated = await api<Card>(`/api/cards/${card.id}`, { method: "PATCH", body: JSON.stringify({ plan }) });
            onCard(updated);
          }}
          onError={setError}
        />
        <dl className="space-y-2 rounded-lg border border-line bg-ink/60 px-3 py-3 text-xs">
          <Meta label="Card id" value={card.id} />
          <Meta label="Branch" value={card.branchName} />
          <Meta label="Worktree" value={card.worktreePath} />
          {card.externalKey ? <Meta label="External key" value={card.externalKey} /> : null}
          {card.pullRequestUrl ? <Meta label="Pull request" value={card.pullRequestUrl} /> : null}
          {card.pullRequestStatus ? <Meta label="PR status" value={card.pullRequestStatus} /> : null}
          <Meta label="Created" value={formatStamp(card.createdAt)} />
          <Meta label="Updated" value={formatStamp(card.updatedAt)} />
        </dl>
      </div>
    </aside>
  );
}

function EditableField({
  label,
  value,
  markdown,
  placeholder,
  onSave,
  onError,
}: {
  label: string;
  value: string;
  markdown: boolean;
  placeholder?: string;
  onSave: (value: string) => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);

  return (
    <section>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{label}</h3>
        {editing ? null : (
          <button type="button" className="text-xs text-muted hover:text-paper" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
      </div>
      {editing ? (
        <div className="mt-1 space-y-2">
          {markdown ? (
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={8}
              placeholder={placeholder}
              aria-label={`${label} editor`}
              className="w-full rounded border border-line bg-ink px-2 py-2 font-mono text-xs leading-relaxed"
            />
          ) : (
            <input value={draft} onChange={(event) => setDraft(event.target.value)} aria-label={`${label} editor`} className="w-full rounded border border-line bg-ink px-2 py-1.5 text-sm" />
          )}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={saving || (!markdown && !draft.trim())}
              className="btn primary"
              style={{ height: 26 }}
              onClick={() => {
                setSaving(true);
                onError(null);
                void onSave(draft)
                  .then(() => setEditing(false))
                  .catch((reason: unknown) => onError(reason instanceof Error ? reason.message : `Could not save ${label.toLowerCase()}`))
                  .finally(() => setSaving(false));
              }}
            >
              Save
            </button>
            <button
              type="button"
              className="btn"
              style={{ height: 26 }}
              onClick={() => {
                setDraft(value);
                setEditing(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : markdown ? (
        value.trim() ? (
          <div className="mt-1 rounded-lg border border-line bg-ink/50 px-3 py-2">
            <MarkdownBody body={value} />
          </div>
        ) : (
          <p className="mt-1 text-sm text-muted">{placeholder ?? "Empty"}</p>
        )
      ) : (
        <p className="mt-1 text-sm font-medium">{value}</p>
      )}
    </section>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{label}</dt>
      <dd className="mt-0.5 break-all font-mono text-[11px] text-paper">{value}</dd>
    </div>
  );
}

function formatStamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}
