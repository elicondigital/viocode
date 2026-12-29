import { useEffect, useMemo, useState } from "react";
import { api, type DmCandidate } from "../api";
import { AgentAvatar } from "./AgentAvatar";

export function DmPicker({
  onPick,
  onClose,
}: {
  onPick: (candidate: DmCandidate) => Promise<void>;
  onClose: () => void;
}) {
  const [candidates, setCandidates] = useState<DmCandidate[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    api<DmCandidate[]>("/api/dms/candidates")
      .then(setCandidates)
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load people and agents"));
  }, []);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return candidates;
    return candidates.filter(
      (item) => item.name.toLowerCase().includes(needle) || item.handle.toLowerCase().includes(needle),
    );
  }, [candidates, query]);

  const agents = filtered.filter((item) => item.peerKind === "agent");
  const teammates = filtered.filter((item) => item.peerKind === "user");

  async function pick(candidate: DmCandidate) {
    setBusyId(`${candidate.peerKind}:${candidate.peerId}`);
    setError(null);
    try {
      await onPick(candidate);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not open the direct message");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="palette dm-picker" onClick={(event) => event.stopPropagation()} role="dialog" aria-label="New direct message">
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Find an agent or teammate"
          aria-label="Find an agent or teammate"
        />
        {error ? <p className="muted" style={{ padding: "10px 14px", color: "var(--deny)" }}>{error}</p> : null}
        {agents.length > 0 ? <p className="dm-picker-label">Agents</p> : null}
        {agents.map((candidate) => (
          <PickerRow
            key={`agent-${candidate.peerId}`}
            candidate={candidate}
            busy={busyId === `agent:${candidate.peerId}`}
            onPick={() => void pick(candidate)}
          />
        ))}
        {teammates.length > 0 ? <p className="dm-picker-label">Teammates</p> : null}
        {teammates.map((candidate) => (
          <PickerRow
            key={`user-${candidate.peerId}`}
            candidate={candidate}
            busy={busyId === `user:${candidate.peerId}`}
            onPick={() => void pick(candidate)}
          />
        ))}
        {filtered.length === 0 && !error ? <p className="muted" style={{ padding: "10px 14px" }}>No matches.</p> : null}
      </div>
    </div>
  );
}

function PickerRow({
  candidate,
  busy,
  onPick,
}: {
  candidate: DmCandidate;
  busy: boolean;
  onPick: () => void;
}) {
  return (
    <button type="button" onClick={onPick} disabled={busy}>
      <AgentAvatar
        name={candidate.name}
        avatarUrl={candidate.avatarUrl}
        handle={candidate.handle}
        human={candidate.peerKind === "user"}
        size={22}
      />
      <span>
        {candidate.name}
        <span className="muted"> · @{candidate.handle}</span>
      </span>
      <span className="muted" style={{ marginLeft: "auto" }}>
        {candidate.existingRoomId ? "Open" : candidate.peerKind === "agent" ? "Agent" : "Teammate"}
      </span>
    </button>
  );
}
