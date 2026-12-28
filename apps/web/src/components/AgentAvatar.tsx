import { mediaUrl } from "../api";

export function AgentAvatar({
  name,
  avatarUrl,
  size = 28,
}: {
  name: string;
  avatarUrl?: string | null;
  size?: number;
}) {
  const initials = monogram(name);
  const src = avatarUrl ? (avatarUrl.startsWith("http") ? avatarUrl : mediaUrl(avatarUrl)) : null;
  if (src) {
    return (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        className="shrink-0 rounded-full border border-line object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-full border border-signal/30 bg-signal/10 font-mono text-[10px] font-semibold text-signal"
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.36)) }}
    >
      {initials}
    </span>
  );
}

export function RolePill({ role }: { role?: string | null }) {
  if (!role) return null;
  return <span className="rounded-full border border-line bg-panel px-1.5 py-0.5 font-mono text-[10px] text-muted">{role}</span>;
}

function monogram(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
}
