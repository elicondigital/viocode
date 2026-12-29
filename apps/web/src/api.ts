import type {
  AgentMemory,
  AgentProfile,
  AppSettings,
  ApprovalRequest,
  AuthSessionInfo,
  AuthStatus,
  Board,
  Card,
  ConnectedRunnerInfo,
  DetectedCli,
  ActiveAgentRun,
  DmCandidate,
  Message,
  MessageAttachment,
  MessageReactionSummary,
  Organization,
  SavedMessage,
  OrganizationMember,
  Project,
  ProjectGroup,
  ProjectAgentRole,
  ProjectGitIntegration,
  ProjectJiraConfig,
  ProviderConfig,
  ReviewComment,
  ReviewPayload,
  Room,
  UserAccount,
  WorkflowColumn,
} from "@viocode/core";
import { resolveApiBase } from "./control-plane";

export type {
  Board,
  Card,
  Message,
  Project,
  ProjectGroup,
  ReviewPayload,
  Room,
  AgentProfile,
  AgentMemory,
  AppSettings,
  ProviderConfig,
  DetectedCli,
  ConnectedRunnerInfo,
  ReviewComment,
  ApprovalRequest,
  AuthSessionInfo,
  AuthStatus,
  ProjectAgentRole,
  ProjectGitIntegration,
  ProjectJiraConfig,
  UserAccount,
  Organization,
  OrganizationMember,
  WorkflowColumn,
  ActiveAgentRun,
  DmCandidate,
  MessageAttachment,
  MessageReactionSummary,
  SavedMessage,
};

export interface AgentInfo {
  id: string;
  label: string;
  kind: "local" | "cli" | "api";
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
  | { type: "agent"; runId: string; adapterId: string; handle?: string; name?: string; parentMessageId?: string | null; event: AgentSocketEvent }
  | { type: "reaction"; messageId: string; reactions: MessageReactionSummary[] }
  | { type: "card"; action: "created" | "updated"; card: Card };

export interface ThreadPayload {
  parent: Message;
  replies: Message[];
}

export class ApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiError";
  }
}

let hostedUi = false;

export function setHostedUi(value: boolean): void {
  hostedUi = value;
}

export function apiBase(): string {
  if (hostedUi) return "";
  return resolveApiBase(localStorage.getItem("viocode.controlPlaneUrl"), window.location);
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = localStorage.getItem("viocode.bearerToken");
  const organizationId = localStorage.getItem("viocode.organizationId");
  const response = await fetch(`${apiBase()}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(organizationId ? { "x-viocode-org": organizationId } : {}),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new ApiError(body?.error?.message ?? response.statusText);
  }
  return (await response.json()) as T;
}

export async function uploadForm<T>(path: string, form: FormData): Promise<T> {
  const token = localStorage.getItem("viocode.bearerToken");
  const organizationId = localStorage.getItem("viocode.organizationId");
  const response = await fetch(`${apiBase()}${path}`, {
    method: "POST",
    credentials: "include",
    body: form,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(organizationId ? { "x-viocode-org": organizationId } : {}),
    },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new ApiError(body?.error?.message ?? response.statusText);
  }
  return (await response.json()) as T;
}

export async function uploadFile(path: string, form: FormData): Promise<MessageAttachment> {
  return uploadForm<MessageAttachment>(path, form);
}

export function mediaUrl(path: string): string {
  return `${apiBase()}${path}`;
}

export function roomSocket(
  roomId: string,
  onPayload: (payload: SocketPayload) => void,
  onState?: (live: boolean) => void,
): () => void {
  let cancelled = false;
  const base = apiBase();
  const proto = (base.startsWith("https") || location.protocol === "https:") ? "wss" : "ws";
  const host = base ? new URL(base).host : location.host;
  const token = localStorage.getItem("viocode.bearerToken");
  const tokenQuery = token ? `&token=${encodeURIComponent(token)}` : "";
  const socket = new WebSocket(`${proto}://${host}/ws?roomId=${encodeURIComponent(roomId)}${tokenQuery}`);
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
