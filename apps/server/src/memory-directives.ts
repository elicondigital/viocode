import type { MemoryTier } from "@viocode/core";

export interface MemoryDirective {
  tier: MemoryTier;
  text: string;
}

const DIRECTIVE = /\[\[MEMORY:(CONSCIOUSNESS|STORE|COLLECTIVE)\]\]\s*([^\n]+)/gi;

const BADGES: Record<MemoryTier, string> = {
  consciousness: "Saved to Consciousness",
  memory: "Saved to Memories",
  collective: "Saved to Collective Consciousness",
};

export function parseMemoryDirectives(body: string): MemoryDirective[] {
  const directives: MemoryDirective[] = [];
  DIRECTIVE.lastIndex = 0;
  for (const match of body.matchAll(DIRECTIVE)) {
    const kind = (match[1] ?? "").toUpperCase();
    const text = (match[2] ?? "").trim();
    if (!text) continue;
    if (kind === "CONSCIOUSNESS") directives.push({ tier: "consciousness", text });
    else if (kind === "COLLECTIVE") directives.push({ tier: "collective", text });
    else directives.push({ tier: "memory", text });
  }
  return directives;
}

export function stripMemoryDirectives(body: string, saved: MemoryDirective[]): string {
  DIRECTIVE.lastIndex = 0;
  const stripped = body.replace(DIRECTIVE, "").replace(/\n{3,}/g, "\n\n").trim();
  if (saved.length === 0) return stripped;
  const unique = [...new Set(saved.map((item) => BADGES[item.tier]))];
  const badges = unique.map((label) => `\`${label}\``).join(" ");
  return stripped ? `${stripped}\n\n${badges}` : badges;
}

export const MEMORY_DIRECTIVE_INSTRUCTIONS = [
  "You can store knowledge with these directives, one fact per line:",
  "[[MEMORY:CONSCIOUSNESS]] <fact> saves a core fact that stays in your context on every run.",
  "[[MEMORY:STORE]] <fact> saves a lookup memory retrieved later when it is relevant.",
  "[[MEMORY:COLLECTIVE]] <fact> saves a shared fact for every agent in this workspace.",
  "Use a directive only when the fact should persist. Keep the rest of your reply as normal chat.",
].join("\n");
