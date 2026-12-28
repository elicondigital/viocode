import type { Board, Card, Message, Project, ReviewPayload, Room } from "@viocode/core";

export type { Board, Card, Message, Project, ReviewPayload, Room };

export interface AgentInfo {
  id: string;
  label: string;
  kind: "local" | "cli";
  command: string | null;
  available: boolean;
}

export interface AgentSocketEvent {
  type: "status" | "token" | "error" | "done";
  text?: string;
  status?: string;
  message?: string;
}

export type SocketPayload =
  | { type: "ready"; roomId: string }
  | { type: "message"; message: Message }
  | { type: "agent"; runId: string; adapterId: string; event: AgentSocketEvent };

export class ApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiError";
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new ApiError(body?.error?.message ?? response.statusText);
  }
  return (await response.json()) as T;
}

export function roomSocket(
  roomId: string,
  onPayload: (payload: SocketPayload) => void,
  onState?: (live: boolean) => void,
): () => void {
  let cancelled = false;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${proto}://${location.host}/ws?roomId=${encodeURIComponent(roomId)}`);
  socket.onopen = () => {
    if (cancelled) {
      socket.close();
      return;
    }
    onState?.(true);
  };
  socket.onclose = () => {
    if (!cancelled) onState?.(false);
  };
  socket.onmessage = (event) => {
    try {
      onPayload(JSON.parse(String(event.data)) as SocketPayload);
    } catch {
      /* ignore malformed frames */
    }
  };
  return () => {
    cancelled = true;
    onState?.(false);
    if (socket.readyState === WebSocket.OPEN) socket.close();
  };
}
