export type HubListener = (payload: unknown) => void;

export class RoomHub {
  private readonly rooms = new Map<string, Set<HubListener>>();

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
}
