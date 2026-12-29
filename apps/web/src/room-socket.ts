export type RoomSocketState = "connecting" | "live" | "reconnecting" | "offline";

export interface RoomSocketPayload {
  type: string;
  [key: string]: unknown;
}

export interface RoomSocketOptions {
  url: string;
  onPayload: (payload: RoomSocketPayload) => void;
  onState?: (state: RoomSocketState) => void;
  onReady?: (info: { reconnected: boolean }) => void;
  createSocket?: (url: string) => WebSocketLike;
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => number;
  clearTimeoutFn?: (id: number) => void;
  addEventListenerFn?: (target: EventTargetLike, type: string, listener: () => void) => void;
  removeEventListenerFn?: (target: EventTargetLike, type: string, listener: () => void) => void;
  documentRef?: DocumentLike | null;
  windowRef?: EventTargetLike | null;
  staleMs?: number;
}

export interface WebSocketLike {
  readyState: number;
  close: (code?: number, reason?: string) => void;
  onopen: ((event: unknown) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

interface EventTargetLike {
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

interface DocumentLike extends EventTargetLike {
  visibilityState?: string;
}

const OPEN = 1;
const FATAL_CLOSE_CODES = new Set([1008, 4001, 4003]);

export function nextBackoffMs(attempt: number): number {
  const base = Math.min(15_000, 500 * 2 ** Math.max(0, attempt));
  const jitter = Math.floor(base * 0.2 * Math.random());
  return base + jitter;
}

export function isFatalSocketClose(code: number, reason = ""): boolean {
  if (FATAL_CLOSE_CODES.has(code)) return true;
  const text = reason.toLowerCase();
  return text.includes("room not found") || text.includes("sign in required") || text.includes("removed from organization");
}

export function connectRoomSocket(options: RoomSocketOptions): () => void {
  const createSocket = options.createSocket ?? ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
  const setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => window.setTimeout(fn, ms));
  const clearTimeoutFn = options.clearTimeoutFn ?? ((id) => window.clearTimeout(id));
  const add = options.addEventListenerFn ?? ((target, type, listener) => target.addEventListener(type, listener));
  const remove = options.removeEventListenerFn ?? ((target, type, listener) => target.removeEventListener(type, listener));
  const doc = options.documentRef === undefined ? (typeof document === "undefined" ? null : document) : options.documentRef;
  const win = options.windowRef === undefined ? (typeof window === "undefined" ? null : window) : options.windowRef;
  const staleMs = options.staleMs ?? 60_000;

  let cancelled = false;
  let attempt = 0;
  let openedOnce = false;
  let socket: WebSocketLike | null = null;
  let retryTimer: number | null = null;
  let staleTimer: number | null = null;
  let lastFrameAt = Date.now();

  const setState = (state: RoomSocketState) => {
    if (!cancelled) options.onState?.(state);
  };

  const clearRetry = () => {
    if (retryTimer != null) {
      clearTimeoutFn(retryTimer);
      retryTimer = null;
    }
  };

  const clearStale = () => {
    if (staleTimer != null) {
      clearTimeoutFn(staleTimer);
      staleTimer = null;
    }
  };

  const armStale = () => {
    clearStale();
    staleTimer = setTimeoutFn(() => {
      if (cancelled) return;
      if (Date.now() - lastFrameAt >= staleMs) {
        socket?.close();
      } else {
        armStale();
      }
    }, staleMs);
  };

  const scheduleReconnect = (immediate = false) => {
    if (cancelled) return;
    clearRetry();
    setState(openedOnce ? "reconnecting" : "connecting");
    const delay = immediate ? 0 : nextBackoffMs(attempt);
    attempt += 1;
    retryTimer = setTimeoutFn(() => {
      retryTimer = null;
      open();
    }, delay);
  };

  const open = () => {
    if (cancelled) return;
    clearRetry();
    setState(openedOnce ? "reconnecting" : "connecting");
    const next = createSocket(options.url);
    socket = next;
    next.onopen = () => {
      if (cancelled || socket !== next) {
        next.close();
        return;
      }
      lastFrameAt = Date.now();
      armStale();
    };
    next.onmessage = (event) => {
      if (cancelled || socket !== next) return;
      lastFrameAt = Date.now();
      armStale();
      try {
        const payload = JSON.parse(String(event.data)) as RoomSocketPayload;
        if (payload?.type === "ping") return;
        if (payload?.type === "ready") {
          const reconnected = openedOnce;
          openedOnce = true;
          attempt = 0;
          setState("live");
          options.onReady?.({ reconnected });
        }
        options.onPayload(payload);
      } catch {
        /* ignore malformed frames */
      }
    };
    next.onclose = (event) => {
      if (socket === next) socket = null;
      clearStale();
      if (cancelled) return;
      if (isFatalSocketClose(event.code, event.reason)) {
        setState("offline");
        return;
      }
      scheduleReconnect(false);
    };
    next.onerror = () => {
      /* close handler reconnects */
    };
  };

  const retryNow = () => {
    if (cancelled) return;
    if (socket && socket.readyState === OPEN) return;
    attempt = 0;
    if (socket) {
      socket.close();
      socket = null;
    }
    scheduleReconnect(true);
  };

  const onVisible = () => {
    if (doc?.visibilityState && doc.visibilityState !== "visible") return;
    retryNow();
  };

  if (doc) add(doc, "visibilitychange", onVisible);
  if (win) add(win, "online", retryNow);

  open();

  return () => {
    cancelled = true;
    clearRetry();
    clearStale();
    if (doc) remove(doc, "visibilitychange", onVisible);
    if (win) remove(win, "online", retryNow);
    options.onState?.("offline");
    socket?.close();
    socket = null;
  };
}

export function roomSocketLabel(state: RoomSocketState): string {
  if (state === "live") return "Live";
  if (state === "offline") return "Offline";
  return "Reconnecting";
}

export function formatElapsed(startedAt: string | null | undefined, now = Date.now()): string {
  if (!startedAt) return "0:00";
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return "0:00";
  const total = Math.max(0, Math.floor((now - started) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function mergeMessagesById<T extends { id: string; createdAt?: string }>(current: T[], incoming: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of current) map.set(item.id, item);
  for (const item of incoming) map.set(item.id, { ...map.get(item.id), ...item });
  return [...map.values()].sort((left, right) => {
    const leftTime = left.createdAt ?? "";
    const rightTime = right.createdAt ?? "";
    if (leftTime === rightTime) return left.id.localeCompare(right.id);
    return leftTime.localeCompare(rightTime);
  });
}
