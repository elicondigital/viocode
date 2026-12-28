import { MarkdownBody } from "./MarkdownBody";

export interface LiveAgent {
  runId: string;
  handle: string;
  name: string;
  phase: "thinking" | "writing";
  text: string;
  parentMessageId: string | null;
}

export function AgentActivity({ agent }: { agent: LiveAgent }) {
  return (
    <article className="rounded-lg border-l-2 border-signal px-2 py-1.5">
      <div className="flex items-center gap-2 text-sm">
        <span className="thinking-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <span className="font-medium">
          @{agent.handle} is {agent.phase}...
        </span>
      </div>
      {agent.text ? <MarkdownBody body={agent.text} muted /> : null}
    </article>
  );
}
