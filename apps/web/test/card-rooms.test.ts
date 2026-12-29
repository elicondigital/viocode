import { describe, expect, it } from "vitest";
import { visibleSidebarCardRooms } from "../src/card-rooms";
import type { Room } from "../src/api";

function room(id: string, cardId: string, lastActivityAt: string): Room {
  return {
    id,
    organizationId: "org",
    projectId: "prj",
    kind: "card",
    title: id,
    cardId,
    participantIds: [],
    workingDir: null,
    dmUserId: null,
    dmPeerKind: null,
    dmPeerId: null,
    createdAt: lastActivityAt,
    updatedAt: lastActivityAt,
    lastActivityAt,
  };
}

describe("sidebar card rooms", () => {
  it("shows the latest active rooms and keeps the open card visible", () => {
    const rooms = [
      room("r1", "c1", "2026-01-01T00:00:06.000Z"),
      room("r2", "c2", "2026-01-01T00:00:05.000Z"),
      room("r3", "c3", "2026-01-01T00:00:04.000Z"),
      room("r4", "c4", "2026-01-01T00:00:03.000Z"),
      room("r5", "c5", "2026-01-01T00:00:02.000Z"),
      room("r6", "c6", "2026-01-01T00:00:01.000Z"),
      room("r7", "c7", "2026-01-01T00:00:00.000Z"),
    ];
    expect(visibleSidebarCardRooms(rooms, null).map((item) => item.cardId)).toEqual(["c1", "c2", "c3", "c4", "c5", "c6"]);
    expect(visibleSidebarCardRooms(rooms, "c7").map((item) => item.cardId)).toEqual(["c1", "c2", "c3", "c4", "c5", "c6", "c7"]);
  });
});
