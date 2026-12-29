import type { WebSocket } from "ws";

export type HubListener = (payload: unknown) => void;

interface TrackedSocket {
  socket: WebSocket;
  userId: string;
  organizationId: string;
}

export const DEFAULT_WS_PING_INTERVAL_MS = 25_000;

export class RoomHub {
  private readonly rooms = new Map<string, Set<HubListener>>();
  private readonly sockets = new Set<TrackedSocket>();

  subscribe(roomId: string, listener: HubListener): () => void {
    let listeners = this.rooms.get(roomId);
    if (!listeners) {
      listeners = new Set();
      this.rooms.set(roomId, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.rooms.delete(roomId);
    };
  }

  publish(roomId: string, payload: unknown): void {
    for (const listener of this.rooms.get(roomId) ?? []) listener(payload);
  }

  trackSocket(socket: WebSocket, userId: string, organizationId: string): void {
    const tracked = { socket, userId, organizationId };
    this.sockets.add(tracked);
    socket.on("close", () => {
      this.sockets.delete(tracked);
    });
  }

  keepAlive(socket: WebSocket, intervalMs = DEFAULT_WS_PING_INTERVAL_MS): void {
    let alive = true;
    const onPong = () => {
      alive = true;
    };
    socket.on("pong", onPong);
    const timer = setInterval(() => {
      if (socket.readyState !== socket.OPEN) return;
      if (!alive) {
        socket.terminate();
        return;
      }
      alive = false;
      try {
        socket.ping();
      } catch {
        socket.terminate();
        return;
      }
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify({ type: "ping" }));
      }
    }, Math.max(10, intervalMs));
    timer.unref?.();
    const stop = () => {
      clearInterval(timer);
      socket.off("pong", onPong);
    };
    socket.on("close", stop);
    socket.on("error", stop);
  }

  disconnectMember(userId: string, organizationId: string): void {
    for (const tracked of [...this.sockets]) {
      if (tracked.userId !== userId || tracked.organizationId !== organizationId) continue;
      this.sockets.delete(tracked);
      if (tracked.socket.readyState === tracked.socket.OPEN || tracked.socket.readyState === tracked.socket.CONNECTING) {
        tracked.socket.close(1008, "Removed from organization");
      }
    }
  }
}
