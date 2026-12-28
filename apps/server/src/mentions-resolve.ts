import { parseMentions, type AgentProfile } from "@viocode/core";
import { aliasAdapterId } from "./agents/registry.js";
import type { RunTarget } from "./runner.js";
import type { Store } from "./store.js";

export async function resolveRunTargets(store: Store, body: string, organizationId?: string): Promise<RunTarget[]> {
  const agents = await store.listAgents(organizationId);
  const handles = new Set(agents.map((agent) => agent.handle));
  const mentions = parseMentions(body, { knownHandles: handles });
  const targets: RunTarget[] = [];
  for (const mention of mentions) {
    if (mention.kind !== "agent" || !mention.adapterId) continue;
    const profile =
      agents.find((agent) => agent.handle === mention.handle) ?? (await store.getAgentByHandle(mention.adapterId, organizationId));
    const adapterId = profile ? profile.provider : aliasAdapterId(mention.adapterId);
    if (targets.some((target) => target.handle === mention.handle && target.adapterId === adapterId)) continue;
    targets.push({
      adapterId,
      agent: profile,
      handle: mention.handle,
    });
  }
  return targets;
}

export function mentionRecords(body: string, agents: AgentProfile[]) {
  const handles = new Set(agents.map((agent) => agent.handle));
  return parseMentions(body, { knownHandles: handles }).map((mention) => ({
    handle: mention.handle,
    kind: mention.kind,
    adapterId: mention.adapterId,
  }));
}
