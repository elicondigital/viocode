import { useEffect, useState } from "react";
import { api, type ReviewComment, type ReviewPayload } from "../api";

export function ReviewPanel({ cardId, refreshToken = 0 }: { cardId: string; refreshToken?: number }) {
  const [review, setReview] = useState<ReviewPayload | null>(null);
  const [tab, setTab] = useState<"diff" | "guardrails">("diff");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setReview(null);
  }, [cardId]);

  async function load() {
    const payload = await api<ReviewPayload>(`/api/cards/${cardId}/review`);
    setReview(payload);
    setError(null);
  }

  useEffect(() => {
    let cancelled = false;
    api<ReviewPayload>(`/api/cards/${cardId}/review`)
      .then((payload) => {
        if (!cancelled) {
          setReview(payload);
          setError(null);
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load review");
      });
    return () => {
      cancelled = true;
    };
  }, [cardId, refreshToken]);

  return (
    <aside className="flex max-h-[22vh] min-h-0 min-w-0 shrink-0 flex-col border-t border-line bg-panel lg:max-h-none lg:border-t-0 lg:border-l">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <TabButton active={tab === "diff"} onClick={() => setTab("diff")}>
          Diff
        </TabButton>
        <TabButton active={tab === "guardrails"} onClick={() => setTab("guardrails")}>
          Guardrails
        </TabButton>
        <span className="ml-auto font-mono text-[10px] uppercase tracking-wider text-muted">{review?.source ?? ""}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {error ? <p className="text-sm text-deny">{error}</p> : null}
        {!review && !error ? <p className="text-sm text-muted">Loading review.</p> : null}
        {review ? <ApprovalBar review={review} cardId={cardId} onChanged={() => void load()} /> : null}
        {review && tab === "diff" ? <DiffView review={review} cardId={cardId} onCommented={() => void load()} /> : null}
        {review && tab === "guardrails" ? <GuardrailView review={review} /> : null}
      </div>
    </aside>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded px-2 py-1 text-sm ${active ? "bg-ink text-paper" : "text-muted"}`}
    >
      {children}
    </button>
  );
}

function ApprovalBar({ review, cardId, onChanged }: { review: ReviewPayload; cardId: string; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = review.approval?.status === "pending";

  async function decide(path: "approve" | "reject") {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/cards/${cardId}/approval/${path}`, { method: "POST", body: JSON.stringify({}) });
      onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update approval");
    } finally {
      setBusy(false);
    }
  }

  async function syncPr() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/cards/${cardId}/sync-pr`, { method: "POST" });
      onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not sync the pull request");
    } finally {
      setBusy(false);
    }
  }

  if (!pending && !review.pullRequest && review.checks.length === 0) return null;

  return (
    <div className="mb-3 space-y-2 rounded border border-line bg-ink p-2">
      {review.pullRequest ? (
        <p className="text-xs text-muted">
          PR {review.pullRequest.number} ({review.pullRequest.state}){" "}
          {review.pullRequest.url ? (
            <a href={review.pullRequest.url} className="text-signal" target="_blank" rel="noreferrer">
              Open
            </a>
          ) : null}
        </p>
      ) : null}
      {review.checks.length > 0 ? (
        <ul className="space-y-1 font-mono text-[11px] text-muted">
          {review.checks.map((check) => (
            <li key={`${check.name}-${check.status}`}>
              {check.name}: {check.conclusion ?? check.status}
            </li>
          ))}
        </ul>
      ) : null}
      {pending ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void decide("approve")}
            className="rounded bg-signal px-2 py-1 text-xs font-medium text-ink disabled:opacity-50"
          >
            Approve Push & Open PR
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void decide("reject")}
            className="rounded border border-deny px-2 py-1 text-xs text-deny disabled:opacity-50"
          >
            Reject
          </button>
        </div>
      ) : null}
      {review.pullRequest ? (
        <button type="button" disabled={busy} onClick={() => void syncPr()} className="text-xs text-signal disabled:opacity-50">
          Sync PR Comments & Status
        </button>
      ) : null}
      {error ? <p className="text-xs text-deny">{error}</p> : null}
    </div>
  );
}

function DiffView({ review, cardId, onCommented }: { review: ReviewPayload; cardId: string; onCommented: () => void }) {
  const [active, setActive] = useState<{ path: string; line: number } | null>(null);
  const [draft, setDraft] = useState("");

  async function submit() {
    if (!active || !draft.trim()) return;
    await api(`/api/cards/${cardId}/comments`, {
      method: "POST",
      body: JSON.stringify({ filePath: active.path, line: active.line, body: draft.trim() }),
    });
    setDraft("");
    setActive(null);
    onCommented();
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">{review.note}</p>
      {review.files.map((file) => (
        <section key={file.path} className="overflow-hidden rounded border border-line">
          <header className="flex items-center justify-between bg-panel-2 px-2 py-1 font-mono text-[11px]">
            <span>{file.path}</span>
            <span className="text-muted">
              +{file.additions} -{file.deletions}
            </span>
          </header>
          {file.hunks.map((hunk) => {
            let newLine = startingLine(hunk.header);
            return (
              <div key={hunk.header} className="max-w-full overflow-x-auto font-mono text-[12px] leading-5">
                <div className="bg-ink px-2 text-muted">{hunk.header}</div>
                {hunk.lines.map((line, index) => {
                  const lineNumber = line.kind === "del" ? null : newLine;
                  if (line.kind !== "del") newLine += 1;
                  const comments = review.comments.filter(
                    (comment) => comment.filePath === file.path && comment.line === (lineNumber ?? -1),
                  );
                  return (
                    <div key={`${hunk.header}-${index}`}>
                      <button
                        type="button"
                        onClick={() => lineNumber && setActive({ path: file.path, line: lineNumber })}
                        className={`block w-full text-left ${lineClass(line.kind)}`}
                      >
                        <span className="mr-2 inline-block w-8 text-right text-muted">{lineNumber ?? ""}</span>
                        {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
                        {line.text}
                      </button>
                      {comments.map((comment) => (
                        <CommentRow key={comment.id} comment={comment} />
                      ))}
                      {active?.path === file.path && active.line === lineNumber ? (
                        <form
                          className="flex gap-2 bg-panel-2 px-2 py-1"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void submit();
                          }}
                        >
                          <input
                            value={draft}
                            onChange={(event) => setDraft(event.target.value)}
                            placeholder="Inline review comment"
                            className="min-w-0 flex-1 rounded border border-line bg-ink px-2 py-1 text-xs"
                          />
                          <button type="submit" className="text-xs text-signal">
                            Comment
                          </button>
                        </form>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}

function CommentRow({ comment }: { comment: ReviewComment }) {
  return (
    <div className="border-l-2 border-info bg-ink px-3 py-1 text-xs">
      <span className="text-muted">{comment.authorName}</span> {comment.body}
    </div>
  );
}

function startingLine(header: string): number {
  const match = /\+(\d+)/.exec(header);
  return match ? Number(match[1]) : 1;
}

function lineClass(kind: "context" | "add" | "del"): string {
  if (kind === "add") return "bg-ok/10 px-2 text-ok";
  if (kind === "del") return "bg-deny/10 px-2 text-deny";
  return "px-2 text-paper/80";
}

function GuardrailView({ review }: { review: ReviewPayload }) {
  const gates = review.guardrails.gates.length ? review.guardrails.gates.join(", ") : "none";
  return (
    <div className="space-y-4 text-sm">
      <dl className="grid grid-cols-3 gap-2 font-mono text-[11px]">
        <Stat label="Steps" value={String(review.guardrails.budgets.maxSteps)} />
        <Stat label="Minutes" value={String(review.guardrails.budgets.maxMinutes)} />
        <Stat label="Tokens" value={String(review.guardrails.budgets.maxTokens)} />
      </dl>
      <p className="text-xs text-muted">Approval gates: {gates}</p>
      <div>
        <h3 className="mb-1 text-xs font-medium uppercase tracking-wider text-muted">Required checks</h3>
        <ul className="space-y-1">
          {review.guardrails.checks.map((check) => (
            <li key={check.name} className="font-mono text-[12px] text-hold">
              {check.name}: pending · {check.command}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3 className="mb-1 text-xs font-medium uppercase tracking-wider text-muted">Events</h3>
        {review.guardrails.events.length === 0 ? (
          <p className="text-xs text-muted">No guardrail events yet. Mention @mock in this card to run the factory.</p>
        ) : (
          <ul className="space-y-2">
            {review.guardrails.events.map((event) => (
              <li key={event.id} className="rounded border border-line px-2 py-1.5">
                <div className="flex items-center gap-2">
                  <Badge decision={event.decision} />
                  <span className="font-mono text-[11px]">{event.subject}</span>
                </div>
                <p className="mt-1 text-xs text-muted">{event.detail}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-line px-2 py-1">
      <div className="text-muted">{label}</div>
      <div className="text-paper">{value}</div>
    </div>
  );
}

function Badge({ decision }: { decision: "allow" | "deny" | "hold" }) {
  const color = decision === "allow" ? "text-ok" : decision === "deny" ? "text-deny" : "text-hold";
  return <span className={`font-mono text-[10px] uppercase ${color}`}>{decision}</span>;
}
