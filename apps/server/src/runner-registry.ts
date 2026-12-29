import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";
import {
  cliCommandForAdapter,
  parseUnifiedDiff,
  type ConnectedRunnerInfo,
  type ReviewFile,
  type RunnerClientMessage,
  type RunnerCliDetection,
  type RunnerJobCommand,
  type RunnerServerMessage,
} from "@viocode/core";

const HEARTBEAT_TIMEOUT_MS = 45_000;

export interface RunnerJobResult {
  status: "succeeded" | "failed" | "cancelled";
  output: string;
  changedFiles: string[];
  unifiedDiff: string;
  worktreePath: string | null;
}

export interface RunnerDiffResult {
  files: ReviewFile[];
  unified: string;
  changedFiles: string[];
  worktreePath: string | null;
}

interface PendingJob {
  resolve: (result: RunnerJobResult) => void;
  reject: (error: Error) => void;
  onChunk: (text: string, stream: "stdout" | "stderr") => void;
}

interface PendingDiff {
  resolve: (result: RunnerDiffResult) => void;
  reject: (error: Error) => void;
}

interface RunnerSession {
  id: string;
  name: string;
  hostname: string;
  clis: RunnerCliDetection;
  repos: string[];
  lastSeen: number;
  socket: WebSocket;
  userId: string;
  organizationId: string;
}

export class RunnerRegistry {
  private readonly sessions = new Map<string, RunnerSession>();
  private readonly jobs = new Map<string, PendingJob>();
  private readonly diffs = new Map<string, PendingDiff>();
  private readonly cachedDiffs = new Map<string, RunnerDiffResult>();
  private pingTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.pingTimer = setInterval(() => this.pingAll(), 20_000);
    this.pingTimer.unref?.();
  }

  attach(socket: WebSocket, userId: string, organizationId: string): void {
    let runnerId: string | null = null;
    socket.on("message", (data) => {
      const message = parseClientMessage(String(data));
      if (!message) return;
      if (message.type === "runner:hello") {
        runnerId = message.runnerId;
        this.sessions.set(message.runnerId, {
          id: message.runnerId,
          name: message.name,
          hostname: message.hostname,
          clis: message.clis,
          repos: message.repos,
          lastSeen: Date.now(),
          socket,
          userId,
          organizationId,
        });
        this.send(socket, { type: "runner:welcome", runnerId: message.runnerId });
        return;
      }
      if (message.type === "runner:heartbeat") {
        const session = this.sessions.get(message.runnerId);
        if (session) session.lastSeen = Date.now();
        return;
      }
      if (message.type === "runner:chunk") {
        this.jobs.get(message.jobId)?.onChunk(message.text, message.stream);
        return;
      }
      if (message.type === "runner:complete") {
        const pending = this.jobs.get(message.jobId);
        if (!pending) return;
        this.jobs.delete(message.jobId);
        pending.resolve({
          status: message.status,
          output: message.output,
          changedFiles: message.changedFiles,
          unifiedDiff: message.unifiedDiff,
          worktreePath: message.worktreePath,
        });
        return;
      }
      if (message.type === "runner:error") {
        const pending = this.jobs.get(message.jobId);
        if (!pending) return;
        this.jobs.delete(message.jobId);
        pending.reject(new Error(message.message));
        return;
      }
      if (message.type === "runner:diff-result") {
        const pending = this.diffs.get(message.requestId);
        if (!pending) return;
        this.diffs.delete(message.requestId);
        if (!message.ok) {
          pending.reject(new Error(message.message ?? "Runner diff failed."));
          return;
        }
        pending.resolve({
          files: parseUnifiedDiff(message.unifiedDiff ?? ""),
          unified: message.unifiedDiff ?? "",
          changedFiles: message.changedFiles ?? [],
          worktreePath: message.worktreePath ?? null,
        });
      }
    });
    socket.on("close", () => {
      if (runnerId) this.sessions.delete(runnerId);
    });
  }

  list(organizationId?: string, userId?: string): ConnectedRunnerInfo[] {
    this.dropStale();
    return [...this.sessions.values()]
      .filter((session) => !organizationId || session.organizationId === organizationId)
      .filter((session) => !userId || session.userId === userId)
      .map((session) => ({
        id: session.id,
        name: session.name,
        hostname: session.hostname,
        status: "online" as const,
        clis: session.clis,
        repos: session.repos,
        lastSeen: new Date(session.lastSeen).toISOString(),
      }));
  }

  findMatch(adapterId: string, repoPath?: string | null, organizationId?: string, userId?: string): RunnerSession | null {
    this.dropStale();
    const command = cliCommandForAdapter(adapterId);
    if (!command || command === "mock") return null;
    const online = [...this.sessions.values()].filter(
      (session) =>
        session.clis[command] &&
        (!organizationId || session.organizationId === organizationId) &&
        (!userId || session.userId === userId),
    );
    if (online.length === 0) return null;
    if (repoPath) {
      const matched = online.find((session) => session.repos.length === 0 || session.repos.includes(repoPath));
      if (matched) return matched;
    }
    return online[0] ?? null;
  }

  findForDiff(repoPath?: string | null, organizationId?: string, userId?: string): RunnerSession | null {
    this.dropStale();
    const online = [...this.sessions.values()].filter(
      (session) => (!organizationId || session.organizationId === organizationId) && (!userId || session.userId === userId),
    );
    if (online.length === 0) return null;
    if (repoPath) {
      const matched = online.find((session) => session.repos.length === 0 || session.repos.includes(repoPath));
      if (matched) return matched;
    }
    return online[0] ?? null;
  }

  detectedClis(organizationId?: string, userId?: string): RunnerCliDetection {
    this.dropStale();
    const detected: RunnerCliDetection = { claude: false, codex: false, opencode: false, git: false };
    for (const session of this.sessions.values()) {
      if (organizationId && session.organizationId !== organizationId) continue;
      if (userId && session.userId !== userId) continue;
      detected.claude ||= session.clis.claude;
      detected.codex ||= session.clis.codex;
      detected.opencode ||= session.clis.opencode;
      detected.git ||= session.clis.git;
    }
    return detected;
  }

  async execute(options: {
    runnerId: string;
    runId: string;
    roomId: string;
    cardId: string | null;
    adapterId: string;
    command: RunnerJobCommand;
    prompt: string;
    instructions?: string;
    memories?: string[];
    env?: Record<string, string>;
    repoPath: string | null;
    branchName: string | null;
    worktreePath: string | null;
    onChunk: (text: string, stream: "stdout" | "stderr") => void;
  }): Promise<RunnerJobResult> {
    const session = this.sessions.get(options.runnerId);
    if (!session || session.socket.readyState !== session.socket.OPEN) {
      throw new Error("The selected runner is no longer connected.");
    }
    const jobId = `job_${randomBytes(8).toString("hex")}`;
    const result = await new Promise<RunnerJobResult>((resolve, reject) => {
      this.jobs.set(jobId, { resolve, reject, onChunk: options.onChunk });
      this.send(session.socket, {
        type: "runner:execute",
        jobId,
        runId: options.runId,
        roomId: options.roomId,
        cardId: options.cardId,
        adapterId: options.adapterId,
        command: options.command,
        prompt: options.prompt,
        instructions: options.instructions,
        memories: options.memories,
        env: options.env,
        repoPath: options.repoPath,
        branchName: options.branchName,
        worktreePath: options.worktreePath,
      });
    });
    if (options.cardId) {
      this.cachedDiffs.set(options.cardId, {
        files: parseUnifiedDiff(result.unifiedDiff),
        unified: result.unifiedDiff,
        changedFiles: result.changedFiles,
        worktreePath: result.worktreePath,
      });
    }
    return result;
  }

  async requestDiff(options: {
    cardId: string;
    repoPath: string;
    branchName: string;
    worktreePath: string;
    organizationId?: string;
    userId?: string;
  }): Promise<RunnerDiffResult | null> {
    const session = this.findForDiff(options.repoPath, options.organizationId, options.userId);
    if (!session) return this.cachedDiffs.get(options.cardId) ?? null;
    const requestId = `dif_${randomBytes(8).toString("hex")}`;
    try {
      const result = await new Promise<RunnerDiffResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.diffs.delete(requestId);
          reject(new Error("Runner diff timed out."));
        }, 10_000);
        timer.unref?.();
        this.diffs.set(requestId, {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
        this.send(session.socket, {
          type: "runner:diff",
          requestId,
          cardId: options.cardId,
          repoPath: options.repoPath,
          branchName: options.branchName,
          worktreePath: options.worktreePath,
        });
      });
      this.cachedDiffs.set(options.cardId, result);
      return result;
    } catch {
      return this.cachedDiffs.get(options.cardId) ?? null;
    }
  }

  cachedDiff(cardId: string): RunnerDiffResult | null {
    return this.cachedDiffs.get(cardId) ?? null;
  }

  close(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    for (const session of this.sessions.values()) session.socket.close();
    this.sessions.clear();
  }

  private pingAll(): void {
    this.dropStale();
    for (const session of this.sessions.values()) {
      this.send(session.socket, { type: "runner:ping" });
    }
  }

  private dropStale(): void {
    const cutoff = Date.now() - HEARTBEAT_TIMEOUT_MS;
    for (const [id, session] of this.sessions) {
      if (session.lastSeen < cutoff || session.socket.readyState !== session.socket.OPEN) {
        this.sessions.delete(id);
      }
    }
  }

  private send(socket: WebSocket, message: RunnerServerMessage): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }
}

function parseClientMessage(raw: string): RunnerClientMessage | null {
  try {
    const parsed = JSON.parse(raw) as RunnerClientMessage;
    if (!parsed || typeof parsed !== "object" || typeof parsed.type !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}
