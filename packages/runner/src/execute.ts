import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  CLI_AGENT_SPECS,
  createClaudeStreamParser,
  createSecretRedactor,
  evaluatePath,
  loadGuardrailFile,
  claudeAutoUnavailableAtStartup,
  claudeUsedAutoMode,
  detectCliCapabilities,
  prepareCliJob,
  redactSecretValues,
  sanitizeServerEnv,
  secretValuesFromEnv,
  type RunnerClientMessage,
  type RunnerJobCommand,
  type RunnerPathInspection,
  type RunnerServerMessage,
} from "@viocode/core";
import { inspectPath } from "./allowlist.js";
import { commandOnPath } from "./detect.js";
import { discoverGitRepos } from "./discover.js";
import type { RunnerRuntime } from "./runtime.js";
import { jobScratchDir } from "./scratch.js";
import { changedFiles, ensureWorktree, isGitRepo, resolveWorktreePath, unifiedDiff } from "./worktree.js";

type ExecuteJob = Extract<RunnerServerMessage, { type: "runner:execute" }>;
type DiffJob = Extract<RunnerServerMessage, { type: "runner:diff" }>;
type InspectJob = Extract<RunnerServerMessage, { type: "runner:inspect" }>;

export async function executeJob(
  job: ExecuteJob,
  runtime: RunnerRuntime,
  send: (message: RunnerClientMessage) => void,
): Promise<void> {
  try {
    const cwd = await prepareCwd(job, runtime);
    const output = await runCommand(job, cwd, runtime, send);
    const files = cwd && (await isGitRepo(cwd)) ? await changedFiles(cwd) : [];
    const diff = cwd && (await isGitRepo(cwd)) ? await unifiedDiff(cwd) : { files: [], unified: "" };
    const guardrails = cwd ? evaluateWorktree(cwd, files) : undefined;
    send({
      type: "runner:complete",
      jobId: job.jobId,
      status: output.status,
      output: redactSecretValues(output.text, secretValuesForJob(job)),
      changedFiles: files,
      unifiedDiff: diff.unified,
      worktreePath: cwd,
      guardrails,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Runner job failed.";
    send({ type: "runner:error", jobId: job.jobId, message });
  }
}

export async function executeDiff(
  job: DiffJob,
  runtime: RunnerRuntime,
  send: (message: RunnerClientMessage) => void,
): Promise<void> {
  try {
    const repoPath = requireAllowedRepo(job.repoPath, runtime, true);
    const worktreePath = resolveWorktreePath(repoPath, job.worktreePath, job.cardId);
    if (!existsSync(worktreePath)) {
      send({
        type: "runner:diff-result",
        requestId: job.requestId,
        ok: true,
        unifiedDiff: "",
        changedFiles: [],
        worktreePath,
      });
      return;
    }
    if (!inspectPath(worktreePath, runtime.allowedFolders, [runtime.scratchRoot]).allowed) {
      throw new Error("The card worktree is outside the folders this runner is allowed to use.");
    }
    const files = await changedFiles(worktreePath);
    const diff = await unifiedDiff(worktreePath);
    send({
      type: "runner:diff-result",
      requestId: job.requestId,
      ok: true,
      unifiedDiff: diff.unified,
      changedFiles: files,
      worktreePath,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the worktree diff.";
    send({ type: "runner:diff-result", requestId: job.requestId, ok: false, message });
  }
}

export function executeInspect(
  job: InspectJob,
  runtime: RunnerRuntime,
  send: (message: RunnerClientMessage) => void,
): void {
  try {
    const repos = discoverGitRepos(runtime.allowedFolders);
    const inspection: RunnerPathInspection | undefined = job.path?.trim()
      ? inspectPath(job.path, runtime.allowedFolders, [runtime.scratchRoot])
      : undefined;
    send({
      type: "runner:inspect-result",
      requestId: job.requestId,
      ok: inspection ? inspection.allowed && inspection.exists && inspection.isDirectory : true,
      allowedFolders: runtime.allowedFolders,
      repos,
      inspection,
      message: inspection?.message ?? undefined,
    });
  } catch (error) {
    send({
      type: "runner:inspect-result",
      requestId: job.requestId,
      ok: false,
      message: error instanceof Error ? error.message : "Could not inspect that folder.",
    });
  }
}

function requireAllowedRepo(repoPath: string | null | undefined, runtime: RunnerRuntime, cardWork: boolean): string {
  const requested = repoPath?.trim() ?? "";
  if (!requested) {
    throw new Error(
      cardWork
        ? "This card needs a folder on your computer. Set your project folder in Settings."
        : "No folder is configured for this job.",
    );
  }
  const inspection = inspectPath(requested, runtime.allowedFolders, [runtime.scratchRoot]);
  if (!inspection.allowed || !inspection.resolvedPath) {
    throw new Error(inspection.message ?? `The runner cannot use ${requested}.`);
  }
  return inspection.resolvedPath;
}

async function prepareCwd(job: ExecuteJob, runtime: RunnerRuntime): Promise<string> {
  const requested = job.repoPath?.trim() ?? "";
  if (!requested) {
    if (job.cardId) {
      throw new Error("This card needs a folder on your computer. Set your project folder in Settings.");
    }
    return jobScratchDir(job.jobId, runtime.dataDir);
  }
  const repoPath = requireAllowedRepo(requested, runtime, Boolean(job.cardId));
  if (!(await isGitRepo(repoPath))) {
    if (job.cardId) {
      throw new Error(`Card work needs a git repository. ${repoPath} is not a git checkout.`);
    }
    return repoPath;
  }
  if (!job.cardId || !job.branchName) return repoPath;
  const worktreePath = resolveWorktreePath(repoPath, job.worktreePath, job.cardId);
  return ensureWorktree(repoPath, job.branchName, worktreePath);
}

async function runCommand(
  job: ExecuteJob,
  cwd: string | null,
  runtime: RunnerRuntime,
  send: (message: RunnerClientMessage) => void,
): Promise<{ status: "succeeded" | "failed"; text: string }> {
  const prompt = composePrompt(job);
  if (job.command === "mock") {
    return runMock(job, prompt, cwd, send);
  }
  const spec = CLI_AGENT_SPECS.find((item) => item.command === job.command);
  if (!spec) throw new Error(`Unknown runner command: ${job.command}`);
  if (!(await commandOnPath(spec.command))) {
    throw new Error(`${spec.label} is not on PATH (looked for ${spec.command}).`);
  }
  const capabilities = detectCliCapabilities(spec.command);
  const jobOptions = {
    command: spec.command,
    prompt,
    serverEnv: job.env,
    localMax: runtime.permissionMax,
    requested: job.requestedPermission,
    cardId: job.cardId,
    roomKind: job.roomKind ?? (job.cardId ? "card" : "channel"),
    cwd,
    scratchRoot: runtime.scratchRoot,
    toolsRoot: runtime.dataDir,
    capabilities,
    extraBlockedCommands: runtime.extraBlockedCommands,
  };
  const prepared = prepareCliJob(jobOptions);
  const first = await spawnCli(spec.command, prepared.spawnCommand, prepared.args, cwd, prepared.env, prepared.secrets, job.jobId, send);
  if (
    spec.command === "claude" &&
    claudeUsedAutoMode(prepared.args) &&
    claudeAutoUnavailableAtStartup({ stderr: first.stderr, stdout: first.stdout })
  ) {
    const fallback = prepareCliJob({
      ...jobOptions,
      capabilities: { ...capabilities, permissionModeAuto: false },
    });
    return spawnCli(spec.command, fallback.spawnCommand, fallback.args, cwd, fallback.env, fallback.secrets, job.jobId, send);
  }
  return first;
}

async function runMock(
  job: ExecuteJob,
  prompt: string,
  cwd: string | null,
  send: (message: RunnerClientMessage) => void,
): Promise<{ status: "succeeded" | "failed"; text: string }> {
  if (cwd) {
    const target = path.join(cwd, "src", "viocode-mock.ts");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `export const prompt = ${JSON.stringify(job.prompt.trim())};\n`);
  }
  const text = [
    "Mock runner.",
    `Prompt: ${prompt.trim()}`,
    job.env && Object.keys(sanitizeServerEnv(job.env)).length > 0
      ? `Env keys: ${Object.keys(sanitizeServerEnv(job.env)).join(", ")}`
      : "No extra env vars.",
  ].join("\n");
  for (const part of text.split(/(\s+)/)) {
    send({ type: "runner:chunk", jobId: job.jobId, stream: "stdout", text: part });
  }
  return { status: "succeeded", text };
}

function spawnCli(
  command: string,
  spawnCommand: string,
  args: string[],
  cwd: string | null,
  env: NodeJS.ProcessEnv,
  secrets: string[],
  jobId: string,
  send: (message: RunnerClientMessage) => void,
): Promise<{ status: "succeeded" | "failed"; text: string; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (!cwd || !existsSync(cwd)) {
      reject(new Error("The runner refused to start a job without a working directory."));
      return;
    }
    const child = spawn(spawnCommand, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutRedactor = createSecretRedactor(secrets);
    const stderrRedactor = createSecretRedactor(secrets);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      const text = stdoutRedactor.push(chunk.toString());
      if (!text) return;
      stdout += text;
      send({ type: "runner:chunk", jobId, stream: "stdout", text });
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const text = stderrRedactor.push(chunk.toString());
      if (!text) return;
      stderr += text;
      send({ type: "runner:chunk", jobId, stream: "stderr", text });
    });
    child.on("error", (error) => reject(error));
    child.on("close", (code) => {
      const stdoutTail = stdoutRedactor.flush();
      const stderrTail = stderrRedactor.flush();
      if (stdoutTail) {
        stdout += stdoutTail;
        send({ type: "runner:chunk", jobId, stream: "stdout", text: stdoutTail });
      }
      if (stderrTail) {
        stderr += stderrTail;
        send({ type: "runner:chunk", jobId, stream: "stderr", text: stderrTail });
      }
      stdout = redactSecretValues(stdout, secrets);
      stderr = redactSecretValues(stderr, secrets);
      const parsed = command === "claude" ? createClaudeStreamParser() : null;
      if (parsed) parsed.push(stdout);
      const finished = parsed?.finish(stdout);
      const text = finished?.streamed ? redactSecretValues(finished.output, secrets) : stdout;
      if (code === 0 && !finished?.isError) resolve({ status: "succeeded", text, stdout, stderr });
      else resolve({ status: "failed", text: (stderr || text || `${command} exited ${code ?? "unknown"}`).trim(), stdout, stderr });
    });
  });
}

function secretValuesForJob(job: ExecuteJob): string[] {
  const sanitized = sanitizeServerEnv(job.env);
  return secretValuesFromEnv(sanitized);
}

function composePrompt(job: ExecuteJob): string {
  const parts: string[] = [];
  if (job.instructions?.trim()) parts.push(job.instructions.trim());
  if (job.memories && job.memories.length > 0) {
    parts.push(`Relevant memories:\n${job.memories.map((item) => `- ${item}`).join("\n")}`);
  }
  parts.push(job.prompt);
  return parts.join("\n\n");
}

function evaluateWorktree(cwd: string, files: string[]) {
  const primary = path.join(cwd, "guardrails.yaml");
  const fallback = path.join(cwd, "guardrails.example.yaml");
  const file = existsSync(primary) ? primary : existsSync(fallback) ? fallback : null;
  if (!file) return undefined;
  try {
    const policy = loadGuardrailFile(file);
    return { paths: files.map((item) => evaluatePath(policy, item)) };
  } catch {
    return undefined;
  }
}

export function commandAvailable(command: RunnerJobCommand, clis: { claude: boolean; codex: boolean; opencode: boolean }): boolean {
  if (command === "mock") return true;
  return clis[command];
}
