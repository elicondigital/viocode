export interface ParsedMention {
  handle: string;
  start: number;
  end: number;
  kind: "agent" | "human";
  adapterId: string | null;
}

const HANDLE = /@([A-Za-z][A-Za-z0-9_-]{0,63}(?:\.[A-Za-z0-9_-]+)*)/g;

const AGENT_ALIASES: Record<string, string> = {
  agent: "mock",
  mock: "mock",
  claude: "cli-claude",
  "claude-code": "cli-claude",
  "cli-claude": "cli-claude",
  "api-claude": "api-claude",
  codex: "cli-codex",
  "cli-codex": "cli-codex",
  "api-codex": "api-codex",
  "api-openai": "api-openai",
  opencode: "cli-opencode",
  "cli-opencode": "cli-opencode",
};

export interface MentionRouterOptions {
  defaultAdapterId?: string;
  knownAdapters?: ReadonlySet<string>;
  knownHandles?: ReadonlySet<string>;
}

function isBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  const previous = text[index - 1] ?? "";
  return !/[A-Za-z0-9@]/.test(previous);
}

export function resolveAgentHandle(
  handle: string,
  options: MentionRouterOptions = {},
): string | null {
  const key = handle.toLowerCase();
  if (options.knownHandles?.has(key)) return key;
  if (key === "agent") return options.defaultAdapterId ?? "mock";
  const adapterId = AGENT_ALIASES[key];
  if (!adapterId) return null;
  if (options.knownAdapters && !options.knownAdapters.has(adapterId)) return null;
  return adapterId;
}

export function parseMentions(text: string, options: MentionRouterOptions = {}): ParsedMention[] {
  const mentions: ParsedMention[] = [];
  HANDLE.lastIndex = 0;
  for (const match of text.matchAll(HANDLE)) {
    const raw = match[1];
    const index = match.index;
    if (!raw || index === undefined || !isBoundary(text, index)) continue;
    const adapterId = resolveAgentHandle(raw, options);
    mentions.push({
      handle: raw.toLowerCase(),
      start: index,
      end: index + raw.length + 1,
      kind: adapterId ? "agent" : "human",
      adapterId,
    });
  }
  return mentions;
}

export function routeAgentMentions(text: string, options: MentionRouterOptions = {}): string[] {
  const ids: string[] = [];
  for (const mention of parseMentions(text, options)) {
    if (mention.adapterId && !ids.includes(mention.adapterId)) ids.push(mention.adapterId);
  }
  return ids;
}

export function builtinAdapterAliases(): Readonly<Record<string, string>> {
  return AGENT_ALIASES;
}
