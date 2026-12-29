import type { Card, Room } from "@viocode/core";
import type { RoomHub } from "./hub.js";
import type { Store } from "./store.js";

export type CardDirectiveAction = "update" | "create";

export interface CardDirective {
  action: CardDirectiveAction;
  cardId?: string;
  title?: string;
  spec?: string;
  plan?: string;
  status?: string;
}

export interface AppliedCardDirective {
  action: CardDirectiveAction;
  card: Card;
  fields: string[];
}

const TAGGED = /\[\[CARD:(UPDATE|CREATE)\]\]\s*([\s\S]*?)\s*\[\[\/CARD\]\]/gi;
const FENCED = /```viocode-card\s*([\s\S]*?)```/gi;
const READY = /\[\[CARD:READY\]\](?:\s*\[\[\/CARD\]\])?/gi;

export const CARD_DIRECTIVE_INSTRUCTIONS = [
  "You can create or update Kanban cards in this project with a structured block.",
  "Update the current card, or a referenced card in this same project:",
  "[[CARD:UPDATE]]",
  '{"cardId":"optional card id","title":"optional","spec":"optional Markdown","plan":"optional Markdown","status":"optional column key"}',
  "[[/CARD]]",
  "Create a new card on this project's board. A linked Card Room is created automatically:",
  "[[CARD:CREATE]]",
  '{"title":"required","spec":"optional Markdown","plan":"optional Markdown","status":"optional column key"}',
  "[[/CARD]]",
  "You may also use a fenced block:",
  "```viocode-card",
  '{"action":"update","spec":"..."}',
  "```",
  "Omit cardId on UPDATE to target the current Card Room. Only cards in this workspace and project can be changed.",
  "Use a CARD:UPDATE or CARD:CREATE block only when asked to create or update a card. Keep the rest of your reply as normal chat.",
  "When card work is finished and the diff is ready for a person to review, emit this block on your own initiative and stop editing:",
  "[[CARD:READY]]",
  "[[/CARD]]",
  "Emit [[CARD:READY]] only after the work is complete. Do not wait to be asked. Do not emit it while you still need to keep editing. Do not treat moving the card to a Review column as a substitute. Viocode shows Approve Push and Open PR only after this ready signal.",
].join("\n");

export function parseReviewReady(body: string): boolean {
  READY.lastIndex = 0;
  return READY.test(body);
}

export function stripReviewReady(body: string): string {
  READY.lastIndex = 0;
  return body.replace(READY, "").replace(/\n{3,}/g, "\n\n").trim();
}

export function parseCardDirectives(body: string): CardDirective[] {
  const directives: CardDirective[] = [];
  TAGGED.lastIndex = 0;
  for (const match of body.matchAll(TAGGED)) {
    const action = (match[1] ?? "").toUpperCase() === "CREATE" ? "create" : "update";
    const parsed = parsePayload(match[2] ?? "", action);
    if (parsed) directives.push(parsed);
  }
  FENCED.lastIndex = 0;
  for (const match of body.matchAll(FENCED)) {
    const parsed = parsePayload(match[1] ?? "");
    if (parsed) directives.push(parsed);
  }
  return directives;
}

export function stripCardDirectives(body: string, applied: AppliedCardDirective[]): string {
  TAGGED.lastIndex = 0;
  FENCED.lastIndex = 0;
  READY.lastIndex = 0;
  const stripped = body.replace(TAGGED, "").replace(FENCED, "").replace(READY, "").replace(/\n{3,}/g, "\n\n").trim();
  if (applied.length === 0) return stripped;
  const badges = applied.map((item) => `[${badgeLabel(item)}](viocode://card/${item.card.id})`).join(" ");
  return stripped ? `${stripped}\n\n${badges}` : badges;
}

export async function applyCardDirectives(options: {
  store: Store;
  hub: RoomHub;
  room: Room;
  organizationId?: string | null;
  directives: CardDirective[];
}): Promise<AppliedCardDirective[]> {
  const applied: AppliedCardDirective[] = [];
  if (options.room.kind === "dm" || !options.room.projectId) return applied;
  const project = await options.store.getProject(options.room.projectId);
  if (!project) return applied;
  if (options.organizationId && project.organizationId && project.organizationId !== options.organizationId) {
    return applied;
  }

  for (const directive of options.directives) {
    try {
      if (directive.action === "create") {
        const title = directive.title?.trim();
        if (!title) continue;
        const card = await options.store.createCard({
          projectId: options.room.projectId,
          title,
          spec: directive.spec ?? "",
          plan: directive.plan ?? "",
          status: directive.status,
        });
        publishCard(options.hub, options.room.id, card, "created");
        applied.push({ action: "create", card, fields: ["title", "spec", "plan", "status"].filter((field) => field === "title" || Boolean(directive[field as "spec" | "plan" | "status"])) });
        continue;
      }

      const targetId = directive.cardId?.trim() || options.room.cardId;
      if (!targetId) continue;
      const existing = await scopedCard(options.store, targetId, options.room.projectId, options.organizationId);
      if (!existing) continue;
      const patch: { title?: string; spec?: string; plan?: string; status?: string } = {};
      if (directive.title?.trim()) patch.title = directive.title.trim();
      if (directive.spec !== undefined) patch.spec = directive.spec;
      if (directive.plan !== undefined) patch.plan = directive.plan;
      if (directive.status?.trim()) patch.status = directive.status.trim();
      if (Object.keys(patch).length === 0) continue;
      const card = await options.store.updateCard(existing.id, patch);
      publishCard(options.hub, options.room.id, card, "updated");
      applied.push({ action: "update", card, fields: Object.keys(patch) });
    } catch {
      /* invalid status or missing card stays a no-op so chat still lands */
    }
  }
  return applied;
}

export function badgeLabel(item: AppliedCardDirective): string {
  if (item.action === "create") return `Created card: ${item.card.title}`;
  const labels = item.fields.map((field) => (field === "status" ? "status" : field));
  if (labels.length === 0) return "Updated card";
  if (labels.length === 1) return `Updated card ${labels[0]}`;
  if (labels.length === 2) return `Updated card ${labels[0]} & ${labels[1]}`;
  return `Updated card ${labels.slice(0, -1).join(", ")} & ${labels[labels.length - 1]}`;
}

async function scopedCard(
  store: Store,
  cardId: string,
  projectId: string,
  organizationId?: string | null,
): Promise<Card | null> {
  const card = await store.getCard(cardId);
  if (!card || card.projectId !== projectId) return null;
  const project = await store.getProject(card.projectId);
  if (!project) return null;
  if (organizationId && project.organizationId && project.organizationId !== organizationId) return null;
  return card;
}

function publishCard(hub: RoomHub, roomId: string, card: Card, action: "created" | "updated"): void {
  const payload = { type: "card", action, card };
  hub.publish(roomId, payload);
  if (card.roomId !== roomId) hub.publish(card.roomId, payload);
}

function parsePayload(raw: string, fallbackAction?: CardDirectiveAction): CardDirective | null {
  const text = raw.trim();
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    const actionRaw = typeof value.action === "string" ? value.action.toLowerCase() : fallbackAction;
    const action: CardDirectiveAction | undefined = actionRaw === "create" || actionRaw === "update" ? actionRaw : fallbackAction;
    if (!action) return null;
    const directive: CardDirective = { action };
    if (typeof value.cardId === "string" && value.cardId.trim()) directive.cardId = value.cardId.trim();
    if (typeof value.title === "string") directive.title = value.title;
    if (typeof value.spec === "string") directive.spec = value.spec;
    if (typeof value.plan === "string") directive.plan = value.plan;
    if (typeof value.status === "string") directive.status = value.status;
    if (action === "create" && !directive.title?.trim()) return null;
    return directive;
  } catch {
    return null;
  }
}
