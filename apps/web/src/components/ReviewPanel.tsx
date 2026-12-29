import { useEffect, useMemo, useState } from "react";
import { api, type ReviewComment, type ReviewPayload } from "../api";
import { AgentAvatar } from "./AgentAvatar";
import { Icon } from "./icons";

export function ReviewPanel({ cardId, refreshToken = 0 }: { cardId: string; refreshToken?: number }) {
  const [review, setReview] = useState<ReviewPayload | null>(null);
  const [tab, setTab] = useState<"diff" | "guardrails">("diff");
  const [error, setError] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState<string | null>(null);

  useEffect(() => {
    setReview(null);
    setActiveFile(null);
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

  const totals = useMemo(() => {
    const files = review?.files ?? [];
    return {
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    };
  }, [review]);

  const ranked = [...(review?.files ?? [])].sort((a, b) => fileRank(a.path) - fileRank(b.path) || b.additions - a.additions);
  const selected = ranked.find((file) => file.path === activeFile) ?? ranked[0] ?? null;

  return (
    <aside className="reviewpane">
      <div className="reviewhead">
        <div className="rtabs">
          <button type="button" className={`rtab ${tab === "diff" ? "active" : ""}`} onClick={() => setTab("diff")}>
            <Icon name="code" />
            Changes {review ? <em>{review.files.length}</em> : null}
          </button>
          <button type="button" className={`rtab ${tab === "guardrails" ? "active" : ""}`} onClick={() => setTab("guardrails")}>
            <Icon name="shield" />
            Guardrails
          </button>
        </div>
        {review && tab === "diff" ? (
          <span className="diffstat" style={{ marginLeft: "auto", fontSize: 11 }}>
            <span className="add">+{totals.additions}</span>
            <span className="del">-{totals.deletions}</span>
          </span>
        ) : null}
      </div>
      {error ? <p className="px-4 py-2 text-sm text-deny">{error}</p> : null}
      {!review && !error ? <p className="px-4 py-3 muted">Loading review.</p> : null}
      {review && tab === "diff" ? (
        <>
          <div className="files">
            {ranked.map((file) => (
              <button key={file.path} type="button" className={`file ${selected?.path === file.path ? "active" : ""}`} onClick={() => setActiveFile(file.path)}>
                <span className={badgeClass(file.path)}>{badgeLabel(file.path)}</span>
                <span className="fname">{file.path}</span>
                {file.path.endsWith("guardrails.yaml") ? (
                  <span className="verified">
                    <Icon name="check" size={11} />
                    verified
                  </span>
                ) : (
                  <span className="diffstat">
                    <span className="add">+{file.additions}</span>
                    <span className="del">-{file.deletions}</span>
                  </span>
                )}
              </button>
            ))}
            {review.files.length === 0 ? <p className="muted" style={{ padding: "4px 8px", fontSize: 12 }}>{review.note}</p> : null}
          </div>
          {selected ? <DiffView review={review} filePath={selected.path} cardId={cardId} onCommented={() => void load()} /> : <div className="diffwrap" />}
        </>
      ) : null}
      {review && tab === "guardrails" ? (
        <div className="diffwrap">
          <GuardrailView review={review} />
        </div>
      ) : null}
      {review ? <ApprovalBar review={review} cardId={cardId} onChanged={() => void load()} /> : null}
    </aside>
  );
}

function ApprovalBar({ review, cardId, onChanged }: { review: ReviewPayload; cardId: string; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = review.approval?.status === "pending";
  const retryPullRequest = review.approval?.status === "approved" && !review.pullRequest;
  const workInProgress = Boolean(review.workInProgress);
  const canApprove = !workInProgress && (review.canApprove || pending || retryPullRequest);
  const canManualPush = !workInProgress && !canApprove && Boolean(review.canManualPush);
  const allowed = review.guardrails.events.filter((event) => event.decision === "allow").length;
  const denied = review.guardrails.events.filter((event) => event.decision === "deny").length;
  const passed = review.checks.filter((check) => check.conclusion === "success" || check.status === "completed").length;

  async function decide(path: "approve" | "reject", manual = false) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/cards/${cardId}/approval/${path}`, { method: "POST", body: JSON.stringify(manual ? { manual: true } : {}) });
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

  return (
    <div className="approval">
      <div className="guardline">
        <span>
          <Icon name="shield" size={14} style={{ color: "#9be37a" }} />
          Guardrails: <b>{denied > 0 ? `${denied} denied` : allowed > 0 ? `${allowed} allowed` : "watching"}</b>
        </span>
        {review.checks.length > 0 ? (
          <>
            <i>·</i>
            <span>
              <b>
                Tests {passed}/{review.checks.length} {passed === review.checks.length ? "passed" : "checked"}
              </b>
            </span>
          </>
        ) : null}
        {workInProgress ? (
          <>
            <i>·</i>
            <span style={{ color: "#ffb020" }}>Work in progress</span>
          </>
        ) : canApprove || canManualPush ? (
          <>
            <i>·</i>
            <span style={{ color: "#ffb020" }}>Push held for approval</span>
          </>
        ) : null}
      </div>
      {review.pullRequest ? (
        <p className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
          PR {review.pullRequest.number} ({review.pullRequest.state}){" "}
          {review.pullRequest.url ? (
            <a href={review.pullRequest.url} className="text-signal" target="_blank" rel="noreferrer">
              Open
            </a>
          ) : null}{" "}
          <button type="button" disabled={busy} onClick={() => void syncPr()} className="text-signal" style={{ background: "none", border: 0, cursor: "pointer" }}>
            Sync PR Comments & Status
          </button>
        </p>
      ) : null}
      <div className="approvalbottom">
        <div className="approvalnote">
          <b>
            {workInProgress
              ? "Work in progress"
              : canApprove
                ? "Ready for your review"
                : canManualPush
                  ? "Review the diff"
                  : review.approval?.status === "approved"
                    ? "Push approved"
                    : "Review the diff"}
          </b>
          <span>
            {workInProgress
              ? "You can view the diff. Approval and push wait until the agent finishes."
              : canApprove
                ? "Nothing is pushed until you approve. If the pull request did not open, fix the token and retry."
                : canManualPush
                  ? "The agent has not marked this work ready. You can still push manually."
                  : "Inline comments stay attached to the selected line."}
          </span>
        </div>
        {canApprove ? (
          <>
            {pending ? (
              <button type="button" disabled={busy} onClick={() => void decide("reject")} className="btn reject">
                Reject
              </button>
            ) : null}
            <button type="button" disabled={busy} onClick={() => void decide("approve")} className="btn primary approve">
              <Icon name="pr" />
              Approve Push & Open PR
            </button>
          </>
        ) : canManualPush ? (
          <button type="button" disabled={busy} onClick={() => void decide("approve", true)} className="btn">
            Push manually
          </button>
        ) : null}
      </div>
      {error ? <p className="text-xs text-deny">{error}</p> : null}
    </div>
  );
}

function DiffView({ review, filePath, cardId, onCommented }: { review: ReviewPayload; filePath: string; cardId: string; onCommented: () => void }) {
  const [active, setActive] = useState<{ path: string; line: number } | null>(null);
  const [draft, setDraft] = useState("");
  const file = review.files.find((item) => item.path === filePath);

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

  if (!file) return null;

  return (
    <div className="diffwrap">
      <div className="diffbox">
        <div className="diffhead">
          <span className="mono" style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <Icon name="file" size={13} style={{ color: "#8eb7ff" }} />
            {file.path}
          </span>
          <span className="muted" style={{ display: "flex", alignItems: "center", gap: 5 }}>
            Unified <Icon name="down" size={11} />
          </span>
        </div>
        {file.hunks.map((hunk) => {
          let oldLine = startingOld(hunk.header);
          let newLine = startingLine(hunk.header);
          return (
            <div key={hunk.header}>
              <div className="hunk">{hunk.header}</div>
              {hunk.lines.map((line, index) => {
                const oldNumber = line.kind === "add" ? null : oldLine;
                const lineNumber = line.kind === "del" ? null : newLine;
                if (line.kind !== "add") oldLine += 1;
                if (line.kind !== "del") newLine += 1;
                const comments = review.comments.filter((comment) => comment.filePath === file.path && comment.line === (lineNumber ?? -1));
                return (
                  <div key={`${hunk.header}-${index}`}>
                    <button
                      type="button"
                      onClick={() => lineNumber && setActive({ path: file.path, line: lineNumber })}
                      className={`dl ${line.kind === "add" ? "dl-add" : line.kind === "del" ? "dl-del" : ""} ${comments.length ? "commented" : ""}`}
                    >
                      <span className="ln">{oldNumber ?? ""}</span>
                      <span className="ln">{lineNumber ?? ""}</span>
                      <span className="sign">{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>
                      <code>{line.text || " "}</code>
                    </button>
                    {comments.map((comment) => (
                      <CommentRow
                        key={comment.id}
                        comment={comment}
                        onReply={() => lineNumber && setActive({ path: file.path, line: lineNumber })}
                        onResolve={() => onCommented()}
                      />
                    ))}
                    {active?.path === file.path && active.line === lineNumber ? (
                      <form
                        className="inline-comment"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void submit();
                        }}
                      >
                        <input
                          value={draft}
                          onChange={(event) => setDraft(event.target.value)}
                          placeholder="Inline review comment"
                          style={{ width: "100%", border: "1px solid var(--line)", background: "#11161a", borderRadius: 4, padding: "6px 8px" }}
                        />
                        <button type="submit" className="btn primary" style={{ marginTop: 8, height: 26 }}>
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
      </div>
    </div>
  );
}

function CommentRow({ comment, onReply, onResolve }: { comment: ReviewComment; onReply: () => void; onResolve: () => void }) {
  const [resolved, setResolved] = useState(false);
  if (resolved) return null;
  return (
    <div className="inline-comment">
      <div className="ic-head">
        <AgentAvatar name={comment.authorName} size={19} human />
        <b>{comment.authorName}</b>
        <span className="muted">{formatAgo(comment.createdAt)}</span>
        <span className="ic-line">Line {comment.line}</span>
      </div>
      <p>{comment.body}</p>
      <div className="ic-actions">
        <button type="button" onClick={onReply}>
          <Icon name="reply" size={11} />
          Reply
        </button>
        <button
          type="button"
          onClick={() => {
            setResolved(true);
            onResolve();
          }}
        >
          <Icon name="check" size={11} />
          Resolve
        </button>
      </div>
    </div>
  );
}

function startingLine(header: string): number {
  const match = /\+(\d+)/.exec(header);
  return match ? Number(match[1]) : 1;
}

function startingOld(header: string): number {
  const match = /-(\d+)/.exec(header);
  return match ? Number(match[1]) : 1;
}

function fileRank(path: string): number {
  if (path.endsWith("guardrails.yaml")) return 3;
  if (/\.(test|spec)\./.test(path)) return 2;
  return 1;
}

function badgeLabel(path: string): string {
  if (path.endsWith(".ts") || path.endsWith(".tsx")) return "TS";
  if (path.endsWith(".yml") || path.endsWith(".yaml") || path.endsWith("guardrails.yaml")) return "Y";
  if (path.endsWith(".js") || path.endsWith(".jsx")) return "JS";
  return path.split(".").pop()?.slice(0, 2).toUpperCase() ?? "F";
}

function badgeClass(path: string): string {
  if (path.endsWith(".ts") || path.endsWith(".tsx") || path.endsWith(".js")) return "ts";
  if (path.endsWith(".yml") || path.endsWith(".yaml")) return "yaml";
  return "ext";
}

function formatAgo(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.round(minutes / 60)}h ago`;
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
