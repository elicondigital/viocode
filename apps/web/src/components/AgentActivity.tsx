import { AgentAvatar, RolePill, runtimeLabel } from "./AgentAvatar";
import { Icon } from "./icons";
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
  provider?: string | null;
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
  const runtime = runtimeLabel(agent.provider, agent.handle);
  return (
    <article className="msg thinking">
      <AgentAvatar name={agent.name} avatarUrl={agent.avatarUrl} handle={agent.handle} role={agent.role} size={32} />
      <div className="msgbody">
        <div className="msghead">
          <b>@{agent.handle}</b>
          {runtime ? (
            <span className={`provider ${runtime.cls}`}>
              <Icon name="terminal" />
              {runtime.label}
            </span>
          ) : null}
          <RolePill role={agent.role} />
          <span className="time">now</span>
        </div>
        <div className="thinkingbox">
          <span className="bigdots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>
            @{agent.handle} is {agent.phase}...
          </span>
        </div>
        {agent.text ? <MarkdownBody body={stripLiveDirectives(agent.text)} muted /> : null}
      </div>
    </article>
  );
}
