import { mediaUrl } from "../api";
import { Icon } from "./icons";

export function avatarTone(name: string, handle?: string | null, role?: string | null): string {
  const key = `${handle ?? ""} ${name} ${role ?? ""}`.toLowerCase();
  if (/\b(cody|claude)\b/.test(key) || key.includes("coder")) return "tone-claude";
  if (/\b(devops|codex)\b/.test(key)) return "tone-codex";
  if (/\b(reviewer|opencode)\b/.test(key)) return "tone-opencode";
  if (/\barchitect\b/.test(key)) return "tone-architect";
  if (/\bmock\b/.test(key)) return "tone-mock";
  return "tone-human";
}

export function AgentAvatar({
  name,
  avatarUrl,
  size = 23,
  handle,
  role,
  human = false,
}: {
  name: string;
  avatarUrl?: string | null;
  size?: number;
  handle?: string | null;
  role?: string | null;
  human?: boolean;
}) {
  const initials = monogram(name);
  const src = avatarUrl ? (avatarUrl.startsWith("http") || avatarUrl.startsWith("blob:") ? avatarUrl : mediaUrl(avatarUrl)) : null;
  const tone = human ? "tone-human" : avatarTone(name, handle, role);
  const sizeClass = size >= 30 ? "md" : size <= 20 ? "sm" : "";
  if (src) {
    return (
      <span className={`avatar ${tone} ${sizeClass}`} style={{ width: size, height: size }}>
        <img src={src} alt="" />
      </span>
    );
  }
  const glyph =
    tone === "tone-claude" ? (
      <Icon name="code" />
    ) : tone === "tone-codex" ? (
      <Icon name="terminal" />
    ) : tone === "tone-opencode" ? (
      <Icon name="eye" />
    ) : (
      initials
    );
  return (
    <span
      aria-hidden="true"
      className={`avatar ${tone} ${sizeClass}`}
      style={{ width: size, height: size, fontSize: Math.max(8, Math.round(size * 0.38)) }}
    >
      {glyph}
    </span>
  );
}

export function RolePill({ role }: { role?: string | null }) {
  if (!role) return null;
  return <span className="provider pmock">{role}</span>;
}

export function runtimeLabel(provider?: string | null, handle?: string | null): { label: string; cls: string } | null {
  const key = `${provider ?? ""} ${handle ?? ""}`.toLowerCase();
  if (key.includes("claude")) return { label: "Claude Code CLI", cls: "pclaude" };
  if (key.includes("codex")) return { label: "Codex CLI", cls: "pcodex" };
  if (key.includes("opencode")) return { label: "OpenCode CLI", cls: "popencode" };
  if (key.includes("mock")) return { label: "Mock", cls: "pmock" };
  if (key.includes("api-") || key.includes("anthropic") || key.includes("openai")) return { label: "API", cls: "papi" };
  return provider ? { label: provider, cls: "papi" } : null;
}

function monogram(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 1).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
}
