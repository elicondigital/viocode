import type { AgentAdapter, AgentEventSink, AgentRunInput, AgentRunResult } from "@viocode/core";

const PLAN = {
  paths: ["src/app.ts", ".env"],
  action: "open_pull_request" as const,
  steps: 4,
  elapsedMs: 1200,
  tokens: 180,
};

export class MockAdapter implements AgentAdapter {
  readonly id = "mock";
  readonly label = "Mock";

  async available(): Promise<boolean> {
    return true;
  }

  async run(input: AgentRunInput, sink: AgentEventSink): Promise<AgentRunResult> {
    const text = [
      "Mock agent.",
      `Prompt: ${input.prompt.trim()}`,
      "I would edit src/app.ts inside this card's worktree.",
      "I would not touch .env.",
      "Opening a pull request waits for a person.",
    ].join("\n");
    sink.emit({ type: "status", status: "running" });
    for (const part of text.split(/(\s+)/)) {
      if (input.signal?.aborted) return { status: "cancelled", output: "", plan: PLAN };
      sink.emit({ type: "token", text: part });
      const delay = input.streamDelayMs ?? 0;
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    }
    return { status: "succeeded", output: text, plan: PLAN };
  }
}
