export interface ClaudeStreamProgress {
  text: string;
}

export interface ClaudeStreamParseResult {
  output: string;
  streamed: boolean;
  isError: boolean;
}

interface ClaudeContentBlock {
  type?: string;
  text?: string;
  name?: string;
  input?: Record<string, unknown>;
}

interface ClaudeStreamEvent {
  type?: string;
  subtype?: string;
  result?: unknown;
  is_error?: boolean;
  error?: unknown;
  message?: {
    content?: ClaudeContentBlock[] | string;
  };
}

export function looksLikeClaudeStreamJson(text: string): boolean {
  const line = text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find(Boolean);
  if (!line || !line.startsWith("{")) return false;
  try {
    const parsed = JSON.parse(line) as ClaudeStreamEvent;
    return Boolean(parsed && typeof parsed === "object" && typeof parsed.type === "string");
  } catch {
    return false;
  }
}

export function parseClaudeStreamJson(stdout: string): ClaudeStreamParseResult {
  const parser = createClaudeStreamParser();
  parser.push(stdout);
  return parser.finish(stdout);
}

export function createClaudeStreamParser(): {
  push(chunk: string): ClaudeStreamProgress[];
  finish(fallback?: string): ClaudeStreamParseResult;
  streamed(): boolean;
} {
  let buffer = "";
  let streamed = false;
  let resultText: string | null = null;
  let assistantText = "";
  let isError = false;
  const raw: string[] = [];

  function consumeLine(line: string): ClaudeStreamProgress[] {
    const trimmed = line.trim();
    if (!trimmed) return [];
    raw.push(trimmed);
    let parsed: ClaudeStreamEvent;
    try {
      parsed = JSON.parse(trimmed) as ClaudeStreamEvent;
    } catch {
      return [];
    }
    if (!parsed || typeof parsed !== "object" || typeof parsed.type !== "string") return [];
    streamed = true;
    const progress: ClaudeStreamProgress[] = [];
    if (parsed.type === "assistant") {
      const content = parsed.message?.content;
      if (typeof content === "string" && content.trim()) {
        assistantText = content;
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) {
            assistantText = block.text;
          }
          if (block?.type === "tool_use" && typeof block.name === "string" && block.name.trim()) {
            progress.push({ text: describeClaudeTool(block.name, block.input) });
          }
        }
      }
    }
    if (parsed.type === "result") {
      if (typeof parsed.result === "string") resultText = parsed.result;
      else if (parsed.result != null) resultText = String(parsed.result);
      if (parsed.is_error || parsed.subtype === "error") isError = true;
      if (typeof parsed.error === "string" && parsed.error.trim() && !resultText) resultText = parsed.error;
    }
    return progress;
  }

  return {
    push(chunk: string): ClaudeStreamProgress[] {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      const progress: ClaudeStreamProgress[] = [];
      for (const line of lines) progress.push(...consumeLine(line));
      return progress;
    },
    finish(fallback = ""): ClaudeStreamParseResult {
      if (buffer.trim()) consumeLine(buffer);
      buffer = "";
      if (!streamed) {
        const text = fallback || raw.join("\n");
        return { output: text, streamed: false, isError: false };
      }
      const output = (resultText ?? assistantText ?? "").trim() ? (resultText ?? assistantText) : fallback;
      return { output, streamed: true, isError };
    },
    streamed(): boolean {
      return streamed;
    },
  };
}

export function describeClaudeTool(name: string, input?: Record<string, unknown>): string {
  const detail = toolDetail(input);
  return detail ? `Using ${name}: ${detail}` : `Using ${name}`;
}

function toolDetail(input?: Record<string, unknown>): string | null {
  if (!input) return null;
  for (const key of ["file_path", "path", "pattern", "query", "command", "url", "description"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) {
      const trimmed = value.trim().replace(/\s+/g, " ");
      return trimmed.length > 80 ? `${trimmed.slice(0, 77)}...` : trimmed;
    }
  }
  return null;
}
