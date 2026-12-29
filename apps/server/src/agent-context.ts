import type { AgentMemory, AgentProfile, Card, ProjectAgentRole, Room } from "@viocode/core";
import { CARD_DIRECTIVE_INSTRUCTIONS } from "./card-directives.js";
import { filterMemoriesForRun } from "./dm-privacy.js";
import { MEMORY_DIRECTIVE_INSTRUCTIONS } from "./memory-directives.js";
import type { MemoryStore } from "./memory.js";
import type { Store } from "./store.js";

export const MAX_AGENT_HOPS = 3;

export async function composeAgentInstructions(options: {
  store: Store;
  memory: MemoryStore;
  agent: AgentProfile | null;
  prompt: string;
  projectId: string | null;
  organizationId?: string;
  room?: Room;
  card?: Card | null;
}): Promise<{ instructions: string; memories: string[] }> {
  const sections: string[] = [];
  const privateDm = options.room?.kind === "dm";
  if (options.agent?.instructions.trim()) sections.push(options.agent.instructions.trim());

  const consciousness = options.agent
    ? await options.memory.list({
        agentId: options.agent.id,
        organizationId: options.organizationId,
        tier: "consciousness",
      })
    : [];
  const visibleConsciousness = options.room
    ? await filterMemoriesForRun(options.store, consciousness, options.room)
    : consciousness;
  if (visibleConsciousness.length > 0) {
    sections.push(`Consciousness (always loaded):\n${visibleConsciousness.map((item) => `- ${item.text}`).join("\n")}`);
  }

  const lookup = options.agent
    ? await options.memory.search(
        options.prompt,
        {
          agentId: options.agent.id,
          projectId: options.projectId ?? undefined,
          organizationId: options.organizationId,
          tier: "memory",
        },
        6,
      )
    : options.projectId
      ? await options.memory.search(
          options.prompt,
          { projectId: options.projectId, organizationId: options.organizationId, tier: "memory" },
          6,
        )
      : [];
  const visibleLookup = options.room ? await filterMemoriesForRun(options.store, lookup, options.room) : lookup;
  if (visibleLookup.length > 0) {
    sections.push(`Relevant memories:\n${visibleLookup.map((item) => `- ${item.text}`).join("\n")}`);
  }

  const collective = await options.memory.search(
    options.prompt,
    { organizationId: options.organizationId, tier: "collective" },
    6,
  );
  const visibleCollective = options.room ? await filterMemoriesForRun(options.store, collective, options.room) : collective;
  if (visibleCollective.length > 0) {
    sections.push(`Collective Consciousness:\n${visibleCollective.map((item) => `- ${item.text}`).join("\n")}`);
  }

  if (!privateDm && options.projectId) {
    const roster = await options.store.listProjectAgentRoles(options.projectId);
    if (roster.length > 0) {
      sections.push(`Project roster:\n${roster.map(formatRosterLine).join("\n")}`);
      sections.push(
        "To hand work to another agent on this project, mention their @handle in your reply. They will be invoked in this same room and thread.",
      );
    } else {
      const agents = await options.store.listAgents(options.organizationId);
      if (agents.length > 0) {
        sections.push(
          `Workspace agents:\n${agents.map((agent) => `- @${agent.handle} (${agent.name})`).join("\n")}`,
        );
      }
    }
  }

  if (options.agent && !privateDm) sections.push(MEMORY_DIRECTIVE_INSTRUCTIONS);
  if (privateDm) {
    sections.push(
      "This is a private direct message. Reply only to the person in this conversation. Do not mention other agents, do not hand work off, and do not write shared memories or board cards.",
    );
  }

  const board = !privateDm && options.projectId ? await options.store.listCards(options.projectId) : [];
  if (options.card) {
    sections.push(
      [
        "Current card:",
        `- id: ${options.card.id}`,
        `- title: ${options.card.title}`,
        `- status: ${options.card.status}`,
        `- spec:\n${options.card.spec.trim() || "(empty)"}`,
        `- plan:\n${options.card.plan.trim() || "(empty)"}`,
      ].join("\n"),
    );
  } else if (options.room) {
    sections.push(`Current room: ${options.room.title} (${options.room.kind}). This room is not a Card Room.`);
  }
  if (board.length > 0) {
    sections.push(
      `Project cards:\n${board
        .slice(0, 40)
        .map((card) => `- ${card.id} · ${card.title} · ${card.status}`)
        .join("\n")}`,
    );
  }
  sections.push(
    "The current request is the message under \"Current message (act on this now):\". Earlier room messages are context for references and pending work. Do not redo requests that were already completed.",
  );
  if (!privateDm) sections.push(CARD_DIRECTIVE_INSTRUCTIONS);

  const memories = [...visibleLookup, ...visibleCollective].map((item) => item.text);
  return { instructions: sections.join("\n\n"), memories };
}

function formatRosterLine(role: ProjectAgentRole): string {
  const duties = role.responsibilities.trim() ? `: ${role.responsibilities.trim()}` : "";
  return `- @${role.agentHandle} (${role.agentName}), ${role.role}${duties}`;
}

export function mentionedAgentHandles(body: string, agents: AgentProfile[], selfHandle: string): string[] {
  const handles = new Set(agents.map((agent) => agent.handle));
  const found: string[] = [];
  const pattern = /@([A-Za-z][A-Za-z0-9_-]{0,63})/g;
  for (const match of body.matchAll(pattern)) {
    const handle = (match[1] ?? "").toLowerCase();
    if (!handles.has(handle)) continue;
    if (handle === selfHandle.toLowerCase()) continue;
    if (!found.includes(handle)) found.push(handle);
  }
  return found;
}

export function memoryTexts(rows: AgentMemory[]): string[] {
  return rows.map((item) => item.text);
}
