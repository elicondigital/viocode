import type { Card } from "@viocode/core";
import type { RoomHub } from "./hub.js";
import { StoreError, type Store } from "./store.js";

export const WORK_IN_PROGRESS_MESSAGE =
  "An agent is still working on this card. Wait until the run finishes before approving or pushing.";

export const NOT_READY_MESSAGE =
  "The agent has not marked this work ready for review. Use Push manually if you still want to publish.";

export async function presentCard(store: Store, card: Card): Promise<Card> {
  const live = await store.getActiveCardRun(card.id);
  return {
    ...card,
    liveHandle: live?.handle ?? null,
    liveName: live?.name ?? null,
  };
}

export async function assertCardIdleForPush(store: Store, cardId: string): Promise<void> {
  if (await store.getActiveCardRun(cardId)) {
    throw new StoreError(409, "work_in_progress", WORK_IN_PROGRESS_MESSAGE);
  }
}

export async function clearCardReadiness(options: {
  store: Store;
  hub: RoomHub;
  cardId: string;
}): Promise<Card | null> {
  const existing = await options.store.getCard(options.cardId);
  if (!existing) return null;
  await options.store.supersedePendingApproval(
    existing.id,
    "New work started on this card, so the previous review is no longer current.",
  );
  const card = existing.reviewReady ? await options.store.setCardReviewReady(existing.id, false) : existing;
  await publishPresentedCard(options.store, options.hub, card);
  return card;
}

export async function markCardReady(options: {
  store: Store;
  hub: RoomHub;
  cardId: string;
}): Promise<Card | null> {
  const existing = await options.store.getCard(options.cardId);
  if (!existing) return null;
  const card = existing.reviewReady ? existing : await options.store.setCardReviewReady(existing.id, true);
  await publishPresentedCard(options.store, options.hub, card);
  return card;
}

export async function clearCardReadinessAfterDecision(options: {
  store: Store;
  hub: RoomHub;
  cardId: string;
}): Promise<Card | null> {
  const existing = await options.store.getCard(options.cardId);
  if (!existing) return null;
  const card = existing.reviewReady ? await options.store.setCardReviewReady(existing.id, false) : existing;
  await publishPresentedCard(options.store, options.hub, card);
  return card;
}

export async function publishPresentedCard(store: Store, hub: RoomHub, card: Card): Promise<void> {
  const presented = await presentCard(store, card);
  hub.publish(presented.roomId, { type: "card", action: "updated", card: presented });
}
