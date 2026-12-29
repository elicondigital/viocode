import type { Room } from "./api";

export const SIDEBAR_CARD_ROOM_LIMIT = 6;

export function roomActivityAt(room: Room): number {
  return Date.parse(room.lastActivityAt || room.updatedAt || room.createdAt) || 0;
}

export function sortRoomsByActivity(rooms: Room[]): Room[] {
  return [...rooms].sort((left, right) => roomActivityAt(right) - roomActivityAt(left) || right.id.localeCompare(left.id));
}

export function visibleSidebarCardRooms(cardRooms: Room[], openCardId: string | null, limit = SIDEBAR_CARD_ROOM_LIMIT): Room[] {
  const ordered = sortRoomsByActivity(cardRooms);
  const top = ordered.slice(0, limit);
  if (!openCardId || top.some((room) => room.cardId === openCardId)) return top;
  const current = ordered.find((room) => room.cardId === openCardId);
  return current ? [...top, current] : top;
}
