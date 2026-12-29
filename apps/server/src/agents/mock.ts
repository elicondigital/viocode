import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AgentAdapter, AgentEventSink, AgentRunInput, AgentRunResult } from "@viocode/core";
import { currentRequestText } from "../room-history.js";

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
    if (input.cwd) {
      const target = path.join(input.cwd, "src", "viocode-mock.ts");
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, `export const prompt = ${JSON.stringify(input.prompt.trim())};\n`);
    }
    const text = [
      "Mock agent.",
      `Prompt: ${input.prompt.trim()}`,
      input.instructions ? `Instructions: ${profileInstructions(input.instructions)}` : "I would edit src/app.ts inside this card's worktree.",
      input.instructions?.includes("Consciousness (always loaded):") ? "Consciousness loaded." : "",
      input.instructions?.includes("Relevant memories:") ? "Lookup memories loaded." : "",
      input.instructions?.includes("Collective Consciousness:") ? "Collective Consciousness loaded." : "",
      input.instructions?.includes("Project roster:") ? "Project roster loaded." : "",
      input.env && Object.keys(input.env).length > 0 ? `Env keys: ${Object.keys(input.env).join(", ")}` : "I would not touch .env.",
      "Opening a pull request waits for a person.",
      input.cwd ? "[[CARD:READY]]\n[[/CARD]]" : "",
      cardDirectiveReply(currentRequestText(input.prompt)),
    ]
      .filter(Boolean)
      .join("\n");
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

function profileInstructions(instructions: string): string {
  const markers = [
    "\n\nConsciousness (always loaded):",
    "\n\nRelevant memories:",
    "\n\nCollective Consciousness:",
    "\n\nProject roster:",
    "\n\nWorkspace agents:",
    "\n\nYou can store knowledge",
    "\n\nCurrent card:",
    "\n\nCurrent room:",
    "\n\nProject cards:",
    "\n\nYou can create or update Kanban cards",
  ];
  let cut = instructions.trim();
  for (const marker of markers) {
    const index = cut.indexOf(marker);
    if (index >= 0) cut = cut.slice(0, index);
  }
  return cut.trim();
}

function cardDirectiveReply(prompt: string): string {
  if (/\[\[CARD:(?:UPDATE|CREATE|READY)\]\]/i.test(prompt) || /```viocode-card/.test(prompt)) return "";

  const text = prompt.replace(/@\S+/g, " ").trim();
  const lower = text.toLowerCase();
  if (/\bcreate (?:a |an |new )?card\b/.test(lower)) {
    const title = capture(text, /(?:titled|called|named)\s+"([^"]+)"/i) ?? capture(text, /(?:titled|called|named)\s+'([^']+)'/i) ?? capture(text, /card(?: titled| called| named)?\s+(.+?)(?:\s+with\b|$)/i) ?? "New card";
    const spec = capture(text, /\bspec(?:ification)?(?:\s+to|\s*[:=]|\s+)\s*(.+?)(?:\s+(?:and\s+)?plan\b|$)/i) ?? "";
    const plan = capture(text, /\bplan(?:\s+to|\s*[:=]|\s+)\s*(.+)$/i) ?? "";
    const status = capture(text, /\bstatus(?:\s+to|\s*[:=])\s+([a-z0-9_]+)/i);
    return ["Created the card.", "[[CARD:CREATE]]", JSON.stringify({ title: title.trim(), spec: spec.trim(), plan: plan.trim(), ...(status ? { status } : {}) }), "[[/CARD]]"].join("\n");
  }
  if (/\b(update|set|write|fill|change)\b/.test(lower) && /\b(spec|plan|title|status|card)\b/.test(lower)) {
    const payload: Record<string, string> = {};
    const title = capture(text, /\btitle(?:\s+to|\s*[:=])\s+"([^"]+)"/i) ?? capture(text, /\btitle(?:\s+to|\s*[:=])\s+(.+?)(?:\s+(?:and\s+)?(?:spec|plan|status)\b|$)/i);
    const spec = capture(text, /\bspec(?:ification)?(?:\s+to|\s*[:=])\s+(.+?)(?:\s+(?:and\s+)?(?:also\s+)?(?:update\s+)?(?:the\s+)?plan\b|$)/i);
    const plan = capture(text, /\bplan(?:\s+to|\s*[:=])\s+(.+)$/i);
    const status = capture(text, /\bstatus(?:\s+to|\s*[:=])\s+([a-z0-9_]+)/i);
    const cardId = capture(text, /\b(crd_[A-Za-z0-9]+)\b/);
    if (title) payload.title = title.trim();
    if (spec) payload.spec = spec.trim();
    if (plan) payload.plan = plan.trim();
    if (status) payload.status = status.trim();
    if (cardId) payload.cardId = cardId;
    if (Object.keys(payload).length === 0) return "";
    return ["Updated the card.", "[[CARD:UPDATE]]", JSON.stringify(payload), "[[/CARD]]"].join("\n");
  }
  return "";
}

function capture(text: string, pattern: RegExp): string | null {
  const match = pattern.exec(text);
  return match?.[1]?.trim() || null;
}
