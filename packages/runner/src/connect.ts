import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { WebSocket } from "ws";
import { RUNNER_PROTOCOL_VERSION, type RunnerClientMessage, type RunnerServerMessage } from "@viocode/core";
import { allowedFoldersFromConfig, autoUpdateFromConfig, extraBlockedCommandsFromConfig, loadRunnerConfig, permissionLevelFromConfig } from "./config.js";
import {
  clearUpdatePending,
  currentRunnerVersion,
  installedRunnerPath,
  installDirFromRunner,
  maybeAutoUpdate,
  RUNNER_UPDATE_INTERVAL_MS,
} from "./update.js";
import { detectClis } from "./detect.js";
import { discoverGitRepos } from "./discover.js";
import { executeDiff, executeInspect, executeJob } from "./execute.js";
import { executePush } from "./push.js";
import { createRunnerRuntime, reloadAllowedFolders, reloadExtraBlockedCommands, reloadPermissionMax, type RunnerRuntime } from "./runtime.js";
import { runnerSocketUrl } from "./url.js";

export interface ConnectOptions {
  server: string;
  token?: string;
  repos?: string[];
  allowedFolders?: string[];
  name?: string;
  runnerId?: string;
  heartbeatMs?: number;
  reconnect?: boolean;
  dataDir?: string;
  configDir?: string;
  log?: (line: string) => void;
  onAuthRejected?: (reason: string) => void;
  onUpdated?: () => void;
}

export const RUNNER_AUTH_REJECTED_MESSAGE =
  "Runner token rejected; generate a new connect command in Settings -> Local Runners";

function isAuthRejection(code: number, reason: string): boolean {
  const detail = reason.toLowerCase();
  return (
    code === 1008 ||
    detail.includes("runner token rejected") ||
    detail.includes("sign in required") ||
    detail.includes("invalid token")
  );
}

export interface RunnerConnection {
  runnerId: string;
  close: () => void;
}

export function startRunnerConnection(options: ConnectOptions): RunnerConnection {
  const runnerId = options.runnerId ?? `rnr_${randomBytes(8).toString("hex")}`;
  const allowedFolders = [...(options.allowedFolders ?? []), ...(options.repos ?? [])];
  const storedAtStart = options.configDir ? loadRunnerConfig(options.configDir) : {};
  const runtime = createRunnerRuntime({
    allowedFolders,
    dataDir: options.dataDir,
    permissionMax: permissionLevelFromConfig(storedAtStart),
    extraBlockedCommands: extraBlockedCommandsFromConfig(storedAtStart),
  });
  const name = options.name?.trim() || hostname();
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const reconnect = options.reconnect ?? true;
  const log = options.log ?? ((line: string) => console.log(line));
  let closed = false;
  let socket: WebSocket | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let attempt = 0;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let updateTimer: NodeJS.Timeout | null = null;
  let updateInFlight = false;

  const send = (message: RunnerClientMessage) => {
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  const refreshAllowlist = () => {
    if (!options.configDir) return false;
    const stored = loadRunnerConfig(options.configDir);
    const foldersChanged = reloadAllowedFolders(runtime, allowedFoldersFromConfig(stored, allowedFolders));
    const permissionChanged = reloadPermissionMax(runtime, permissionLevelFromConfig(stored));
    const blockedChanged = reloadExtraBlockedCommands(runtime, extraBlockedCommandsFromConfig(stored));
    return foldersChanged || permissionChanged || blockedChanged;
  };

  const announce = () => {
    refreshAllowlist();
    void detectClis().then((clis) => {
      send({
        type: "runner:hello",
        runnerId,
        name,
        hostname: hostname(),
        clis,
        repos: discoverGitRepos(runtime.allowedFolders),
        protocolVersion: RUNNER_PROTOCOL_VERSION,
        allowedFolders: runtime.allowedFolders,
        permissionLevel: runtime.permissionMax,
        version: currentRunnerVersion(installedRunnerPath() ? installDirFromRunner(installedRunnerPath()!) : runtime.dataDir),
        autoUpdate: options.configDir ? autoUpdateFromConfig(loadRunnerConfig(options.configDir)) : true,
      });
      const runnerPath = installedRunnerPath();
      if (runnerPath) clearUpdatePending(installDirFromRunner(runnerPath));
    });
  };

  const maybeUpdate = () => {
    if (updateInFlight) return;
    updateInFlight = true;
    void maybeAutoUpdate({
      server: options.server,
      configDir: options.configDir,
      activeJobs: () => runtime.activeJobs,
      log,
    })
      .then((result) => {
        if (result === "updated" && runtime.activeJobs === 0) options.onUpdated?.();
      })
      .finally(() => {
        updateInFlight = false;
      });
  };

  const connect = () => {
    if (closed) return;
    const url = runnerSocketUrl(options.server);
    const headers: Record<string, string> = {};
    if (options.token) headers.authorization = `Bearer ${options.token}`;
    socket = new WebSocket(url, { headers });
    socket.on("open", () => {
      attempt = 0;
      log(`Connected to ${url} as ${name} (${runnerId}).`);
      announce();
      maybeUpdate();
      heartbeat = setInterval(() => {
        if (refreshAllowlist()) announce();
        else send({ type: "runner:heartbeat", runnerId });
      }, heartbeatMs);
      heartbeat.unref?.();
      if (updateTimer) clearInterval(updateTimer);
      updateTimer = setInterval(() => maybeUpdate(), options.heartbeatMs ? Math.max(options.heartbeatMs, RUNNER_UPDATE_INTERVAL_MS) : RUNNER_UPDATE_INTERVAL_MS);
      updateTimer.unref?.();
    });
    socket.on("message", (data) => {
      refreshAllowlist();
      void handleMessage(String(data), runtime, send, runnerId);
    });
    socket.on("close", (code, reason) => {
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = null;
      if (updateTimer) clearInterval(updateTimer);
      updateTimer = null;
      socket = null;
      if (closed) return;
      const detail = reason.toString() || `code ${code}`;
      log(`Disconnected from control plane (${detail}).`);
      if (isAuthRejection(code, detail)) {
        log(RUNNER_AUTH_REJECTED_MESSAGE);
        closed = true;
        options.onAuthRejected?.(detail);
        return;
      }
      if (!reconnect) return;
      const delay = Math.min(30_000, 1000 * 2 ** attempt);
      attempt += 1;
      log(`Reconnecting in ${delay}ms.`);
      reconnectTimer = setTimeout(connect, delay);
    });
    socket.on("error", (error) => {
      log(`Runner socket error: ${error.message}`);
    });
  };

  connect();

  return {
    runnerId,
    close: () => {
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      if (updateTimer) clearInterval(updateTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close();
    },
  };
}

async function handleMessage(
  raw: string,
  runtime: RunnerRuntime,
  send: (message: RunnerClientMessage) => void,
  runnerId: string,
): Promise<void> {
  let parsed: RunnerServerMessage;
  try {
    parsed = JSON.parse(raw) as RunnerServerMessage;
  } catch {
    return;
  }
  if (parsed.type === "runner:welcome") return;
  if (parsed.type === "runner:ping") {
    send({ type: "runner:heartbeat", runnerId });
    return;
  }
  runtime.activeJobs += 1;
  try {
    if (parsed.type === "runner:execute") {
      await executeJob(parsed, runtime, send);
      return;
    }
    if (parsed.type === "runner:diff") {
      await executeDiff(parsed, runtime, send);
      return;
    }
    if (parsed.type === "runner:inspect") {
      executeInspect(parsed, runtime, send);
      return;
    }
    if (parsed.type === "runner:push") {
      await executePush(parsed, runtime, send);
    }
  } finally {
    runtime.activeJobs = Math.max(0, runtime.activeJobs - 1);
  }
}
