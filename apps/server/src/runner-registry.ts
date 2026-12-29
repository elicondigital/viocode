import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";
import {
  cliCommandForAdapter,
  parseUnifiedDiff,
  requestedPermissionForJob,
  RUNNER_ALLOWLIST_PROTOCOL_VERSION,
  RUNNER_PROTOCOL_VERSION,
  RUNNER_PUSH_PROTOCOL_VERSION,
  RUNNER_SELF_UPDATE_PROTOCOL_VERSION,
  type ConnectedRunnerInfo,
  type ReviewFile,
  type RunnerClientMessage,
  type RunnerCliDetection,
  type RunnerJobCommand,
  type RunnerPathInspection,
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

export interface RunnerPushResult {
  branchName: string;
  headSha: string;
  committed: boolean;
  usedExistingCredentials: boolean;
  remoteUrl: string | null;
  defaultBaseBranch: string | null;
}

interface PendingJob {
  runnerId: string;
  resolve: (result: RunnerJobResult) => void;
  reject: (error: Error) => void;
  onChunk: (text: string, stream: "stdout" | "stderr") => void;
}

interface PendingDiff {
  resolve: (result: RunnerDiffResult) => void;
  reject: (error: Error) => void;
}

interface PendingPush {
  resolve: (result: RunnerPushResult) => void;
  reject: (error: Error) => void;
}

export interface RunnerInspectResult {
  ok: boolean;
  allowedFolders: string[];
  repos: string[];
  inspection?: RunnerPathInspection;
  message?: string;
}

interface PendingInspect {
  resolve: (result: RunnerInspectResult) => void;
  reject: (error: Error) => void;
}

interface RunnerSession {
  id: string;
  name: string;
  hostname: string;
  clis: RunnerCliDetection;
  repos: string[];
  allowedFolders: string[];
  protocolVersion: number;
  permissionLevel: string | null;
  version: string | null;
  autoUpdate: boolean | null;
  lastSeen: number;
  socket: WebSocket;
  userId: string;
  organizationId: string;
}

export class RunnerRegistry {
  private readonly sessions = new Map<string, RunnerSession>();
  private readonly jobs = new Map<string, PendingJob>();
  private readonly diffs = new Map<string, PendingDiff>();
  private readonly pushes = new Map<string, PendingPush>();
  private readonly inspects = new Map<string, PendingInspect>();
  private readonly cachedDiffs = new Map<string, RunnerDiffResult>();
  private pingTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.pingTimer = setInterval(() => this.pingAll(), 20_000);
    this.pingTimer.unref?.();
  }

  disconnectMember(userId: string, organizationId: string): void {
    for (const [runnerId, session] of this.sessions) {
      if (session.userId !== userId || session.organizationId !== organizationId) continue;
      this.sessions.delete(runnerId);
      if (session.socket.readyState === session.socket.OPEN || session.socket.readyState === session.socket.CONNECTING) {
        session.socket.close(1008, "Removed from organization");
      }
    }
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
          allowedFolders: message.allowedFolders ?? [],
          protocolVersion: message.protocolVersion ?? 1,
          permissionLevel: message.permissionLevel ?? null,
          version: message.version ?? null,
          autoUpdate: typeof message.autoUpdate === "boolean" ? message.autoUpdate : null,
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
        return;
      }
      if (message.type === "runner:push-result") {
        const pending = this.pushes.get(message.requestId);
        if (!pending) return;
        this.pushes.delete(message.requestId);
        if (!message.ok) {
          const error = new Error(message.message ?? "Runner push failed.") as Error & { code?: string };
          error.code = message.code;
          pending.reject(error);
          return;
        }
        pending.resolve({
          branchName: message.branchName ?? "",
          headSha: message.headSha ?? "",
          committed: Boolean(message.committed),
          usedExistingCredentials: Boolean(message.usedExistingCredentials),
          remoteUrl: message.remoteUrl ?? null,
          defaultBaseBranch: message.defaultBaseBranch ?? null,
        });
        return;
      }
      if (message.type === "runner:inspect-result") {
        const pending = this.inspects.get(message.requestId);
        if (!pending) return;
        this.inspects.delete(message.requestId);
        pending.resolve({
          ok: message.ok,
          allowedFolders: message.allowedFolders ?? [],
          repos: message.repos ?? [],
          inspection: message.inspection,
          message: message.message,
        });
      }
    });
    socket.on("close", () => {
      if (!runnerId) return;
      this.sessions.delete(runnerId);
      this.failJobsForRunner(runnerId, "The runner disconnected.");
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
        allowedFolders: session.allowedFolders,
        protocolVersion: session.protocolVersion,
        needsUpgrade: session.protocolVersion < RUNNER_PROTOCOL_VERSION,
        permissionLevel: session.permissionLevel,
        version: session.version,
        autoUpdate: session.autoUpdate,
        canSelfUpdate: session.protocolVersion >= RUNNER_SELF_UPDATE_PROTOCOL_VERSION,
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
    void repoPath;
    return online[0] ?? null;
  }

  findForDiff(repoPath?: string | null, organizationId?: string, userId?: string): RunnerSession | null {
    this.dropStale();
    const online = [...this.sessions.values()].filter(
      (session) => (!organizationId || session.organizationId === organizationId) && (!userId || session.userId === userId),
    );
    void repoPath;
    return online[0] ?? null;
  }

  findOnline(organizationId?: string, userId?: string): RunnerSession | null {
    this.dropStale();
    return (
      [...this.sessions.values()].find(
        (session) => (!organizationId || session.organizationId === organizationId) && (!userId || session.userId === userId),
      ) ?? null
    );
  }

  runnerSupportsAllowlist(session: { protocolVersion: number }): boolean {
    return session.protocolVersion >= RUNNER_ALLOWLIST_PROTOCOL_VERSION;
  }

  legacyRunnerAllowsPath(session: { protocolVersion: number; repos: string[] }, repoPath: string | null): boolean {
    if (session.protocolVersion >= RUNNER_ALLOWLIST_PROTOCOL_VERSION) return true;
    if (!repoPath) return false;
    return session.repos.includes(repoPath);
  }

  async inspect(options: {
    organizationId?: string;
    userId?: string;
    path?: string | null;
  }): Promise<RunnerInspectResult | null> {
    const session = this.findOnline(options.organizationId, options.userId);
    if (!session) return null;
    if (session.protocolVersion < RUNNER_ALLOWLIST_PROTOCOL_VERSION) {
      const requested = options.path?.trim() || "";
      const allowed = !requested || session.repos.includes(requested);
      return {
        ok: allowed,
        allowedFolders: session.repos,
        repos: session.repos,
        inspection: requested
          ? {
              path: requested,
              resolvedPath: allowed ? requested : null,
              exists: allowed,
              isDirectory: allowed,
              isGitRepo: allowed,
              allowed,
              message: allowed
                ? null
                : "This runner is outdated and still pins a single repository. Copy the install command in Settings and rerun it on your computer.",
            }
          : undefined,
        message: allowed
          ? undefined
          : "This runner is outdated and still pins a single repository. Copy the install command in Settings and rerun it on your computer.",
      };
    }
    const requestId = `ins_${randomBytes(8).toString("hex")}`;
    return await new Promise<RunnerInspectResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.inspects.delete(requestId);
        reject(new Error("Runner folder inspection timed out."));
      }, 8_000);
      timer.unref?.();
      this.inspects.set(requestId, {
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
        type: "runner:inspect",
        requestId,
        path: options.path ?? null,
      });
    });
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
    roomKind?: "card" | "channel" | "dm";
    requestedPermission?: string;
    onChunk: (text: string, stream: "stdout" | "stderr") => void;
  }): Promise<RunnerJobResult> {
    const session = this.sessions.get(options.runnerId);
    if (!session || session.socket.readyState !== session.socket.OPEN) {
      throw new Error("The selected runner is no longer connected.");
    }
    const jobId = `job_${randomBytes(8).toString("hex")}`;
    const result = await new Promise<RunnerJobResult>((resolve, reject) => {
      this.jobs.set(jobId, { runnerId: options.runnerId, resolve, reject, onChunk: options.onChunk });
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
        roomKind: options.roomKind,
        requestedPermission: options.requestedPermission ?? requestedPermissionForJob({
          cardId: options.cardId,
          roomKind: options.roomKind,
        }),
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

  runnerSupportsPush(session: { protocolVersion: number }): boolean {
    return session.protocolVersion >= RUNNER_PUSH_PROTOCOL_VERSION;
  }

  async requestPush(options: {
    runnerId: string;
    cardId: string;
    repoPath: string;
    branchName: string;
    worktreePath: string;
    remoteUrl: string;
    defaultBaseBranch: string;
    commitMessage: string;
    diffFingerprint?: string | null;
    env?: Record<string, string>;
  }): Promise<RunnerPushResult> {
    const session = this.sessions.get(options.runnerId);
    if (!session || session.socket.readyState !== session.socket.OPEN) {
      throw new Error("The selected runner is no longer connected.");
    }
    if (session.protocolVersion < RUNNER_PUSH_PROTOCOL_VERSION) {
      throw new Error("This runner is outdated and cannot push after approval. Copy the install command in Settings and rerun it on your computer.");
    }
    const requestId = `psh_${randomBytes(8).toString("hex")}`;
    return await new Promise<RunnerPushResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pushes.delete(requestId);
        reject(new Error("Runner push timed out."));
      }, 60_000);
      timer.unref?.();
      this.pushes.set(requestId, {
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
        type: "runner:push",
        requestId,
        cardId: options.cardId,
        repoPath: options.repoPath,
        branchName: options.branchName,
        worktreePath: options.worktreePath,
        remoteUrl: options.remoteUrl,
        defaultBaseBranch: options.defaultBaseBranch,
        commitMessage: options.commitMessage,
        diffFingerprint: options.diffFingerprint ?? null,
        env: options.env,
      });
    });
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
        this.failJobsForRunner(id, "The runner stopped responding.");
      }
    }
  }

  private failJobsForRunner(runnerId: string, message: string): void {
    for (const [jobId, pending] of this.jobs) {
      if (pending.runnerId !== runnerId) continue;
      this.jobs.delete(jobId);
      pending.reject(new Error(message));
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
