import { AgentAvatar, RolePill } from "./AgentAvatar";
import { MarkdownBody } from "./MarkdownBody";

export interface LiveAgent {
  runId: string;
  handle: string;
  name: string;
  phase: "thinking" | "writing";
  text: string;
  parentMessageId: string | null;
  avatarUrl?: string | null;
  role?: string | null;
}

export function stripLiveDirectives(text: string): string {
  return text
    .replace(/\[\[CARD:(?:UPDATE|CREATE)\]\][\s\S]*?(?:\[\[\/CARD\]\]|$)/gi, "")
    .replace(/```viocode-card[\s\S]*?(?:```|$)/gi, "")
    .replace(/\[\[MEMORY:(?:CONSCIOUSNESS|STORE|COLLECTIVE)\]\][^\n]*/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function AgentActivity({ agent }: { agent: LiveAgent }) {
  return (
    <article className="rounded-lg border-l-2 border-signal px-2 py-1.5">
      <div className="flex items-center gap-2 text-sm">
        <AgentAvatar name={agent.name} avatarUrl={agent.avatarUrl} size={22} />
        <span className="thinking-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <span className="font-medium">
          @{agent.handle} is {agent.phase}...
        </span>
        <RolePill role={agent.role} />
      </div>
      {agent.text ? <MarkdownBody body={stripLiveDirectives(agent.text)} muted /> : null}
    </article>
  );
}
