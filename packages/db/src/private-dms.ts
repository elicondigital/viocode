export interface LegacyDmAgent {
  id: string;
  handle: string;
  name: string;
}

export interface LegacyDmMember {
  userId: string;
  handle: string;
  displayName: string;
}

export type LegacyDmDecision =
  | { action: "channel" }
  | { action: "agent"; userId: string; agentId: string; agentName: string; pairKey: string }
  | { action: "user"; userIds: [string, string]; pairKey: string; title: string };

export function normalizeDmTitle(title: string): string {
  return title.trim().replace(/^@/, "").toLowerCase();
}

export function agentDmPairKey(organizationId: string, userId: string, agentId: string): string {
  return `org:${organizationId}:user:${userId}:agent:${agentId}`;
}

export function userDmPairKey(organizationId: string, leftUserId: string, rightUserId: string): string {
  const [first, second] = [leftUserId, rightUserId].sort();
  return `org:${organizationId}:users:${first}:${second}`;
}

export function decideLegacyDm(input: {
  title: string;
  organizationId: string | null;
  agents: LegacyDmAgent[];
  members: LegacyDmMember[];
  humanAuthorIds: string[];
}): LegacyDmDecision {
  if (!input.organizationId) return { action: "channel" };
  const needle = normalizeDmTitle(input.title);
  if (!needle) return { action: "channel" };

  const agentMatches = input.agents.filter(
    (agent) => agent.handle.toLowerCase() === needle || agent.name.trim().toLowerCase() === needle,
  );
  const memberMatches = input.members.filter(
    (member) => member.handle.toLowerCase() === needle || member.displayName.trim().toLowerCase() === needle,
  );
  if (agentMatches.length + memberMatches.length !== 1) return { action: "channel" };

  const authors = [...new Set(input.humanAuthorIds.filter(Boolean))];
  const memberIds = new Set(input.members.map((member) => member.userId));

  if (agentMatches.length === 1) {
    const agent = agentMatches[0]!;
    let ownerId: string | null = null;
    if (authors.length === 1 && memberIds.has(authors[0]!)) ownerId = authors[0]!;
    else if (authors.length === 0 && input.members.length === 1) ownerId = input.members[0]!.userId;
    if (!ownerId) return { action: "channel" };
    return {
      action: "agent",
      userId: ownerId,
      agentId: agent.id,
      agentName: agent.name,
      pairKey: agentDmPairKey(input.organizationId, ownerId, agent.id),
    };
  }

  const peer = memberMatches[0]!;
  if (authors.length !== 2) return { action: "channel" };
  if (!authors.every((id) => memberIds.has(id))) return { action: "channel" };
  if (!authors.includes(peer.userId)) return { action: "channel" };
  const otherId = authors.find((id) => id !== peer.userId);
  if (!otherId) return { action: "channel" };
  const userIds = [peer.userId, otherId].sort() as [string, string];
  return {
    action: "user",
    userIds,
    pairKey: userDmPairKey(input.organizationId, userIds[0], userIds[1]),
    title: peer.displayName,
  };
}
