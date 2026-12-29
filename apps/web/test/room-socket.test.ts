import { describe, expect, it } from "vitest";
import {
  connectRoomSocket,
  isFatalSocketClose,
  formatElapsed,
  mergeMessagesById,
  nextBackoffMs,
  roomSocketLabel,
  type WebSocketLike,
} from "../src/room-socket";

class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  close(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: "" });
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  message(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

describe("room socket reconnect", () => {
  it("reconnects after a drop and reports reconnecting", async () => {
    const sockets: FakeSocket[] = [];
    const states: string[] = [];
    const ready: boolean[] = [];
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const close = connectRoomSocket({
      url: "ws://example/ws",
      onPayload: () => undefined,
      onState: (state) => states.push(state),
      onReady: ({ reconnected }) => ready.push(reconnected),
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      setTimeoutFn: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      },
      clearTimeoutFn: () => undefined,
      documentRef: null,
      windowRef: null,
    });
    expect(sockets).toHaveLength(1);
    sockets[0]?.open();
    sockets[0]?.message({ type: "ready", roomId: "rom_1" });
    expect(states.at(-1)).toBe("live");
    sockets[0]?.close();
    expect(states.at(-1)).toBe("reconnecting");
    const retry = timers.find((item) => item.ms > 0 && item.ms !== 60_000);
    retry?.fn();
    expect(sockets).toHaveLength(2);
    sockets[1]?.open();
    sockets[1]?.message({ type: "ready", roomId: "rom_1" });
    expect(ready).toEqual([false, true]);
    expect(states.at(-1)).toBe("live");
    close();
  });

  it("stops retrying when the room is gone", () => {
    const sockets: FakeSocket[] = [];
    const states: string[] = [];
    connectRoomSocket({
      url: "ws://example/ws",
      onPayload: () => undefined,
      onState: (state) => states.push(state),
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      setTimeoutFn: () => 1,
      clearTimeoutFn: () => undefined,
      documentRef: null,
      windowRef: null,
    });
    sockets[0]?.onclose?.({ code: 1008, reason: "Room not found" });
    expect(states.at(-1)).toBe("offline");
    expect(sockets).toHaveLength(1);
  });

  it("merges catch-up messages without duplicates", () => {
    const merged = mergeMessagesById(
      [{ id: "msg_1", createdAt: "2026-01-01T00:00:00.000Z", body: "old" }],
      [
        { id: "msg_1", createdAt: "2026-01-01T00:00:00.000Z", body: "old" },
        { id: "msg_2", createdAt: "2026-01-01T00:00:01.000Z", body: "new" },
      ],
    );
    expect(merged.map((item) => item.id)).toEqual(["msg_1", "msg_2"]);
  });

  it("treats access failures as fatal and labels reconnecting", () => {
    expect(isFatalSocketClose(1008, "Sign in required")).toBe(true);
    expect(isFatalSocketClose(1006, "")).toBe(false);
    expect(nextBackoffMs(0)).toBeGreaterThanOrEqual(500);
    expect(roomSocketLabel("reconnecting")).toBe("Reconnecting");
    expect(formatElapsed("2026-01-01T00:00:00.000Z", Date.parse("2026-01-01T00:01:05.000Z"))).toBe("1:05");
  });
});
