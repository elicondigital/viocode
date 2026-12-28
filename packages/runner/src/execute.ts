import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  CLI_AGENT_SPECS,
  evaluatePath,
  loadGuardrailFile,
  type RunnerClientMessage,
  type RunnerJobCommand,
  type RunnerServerMessage,
} from "@viocode/core";
import { commandOnPath } from "./detect.js";
import { changedFiles, ensureWorktree, isGitRepo, resolveWorktreePath, unifiedDiff } from "./worktree.js";

type ExecuteJob = Extract<RunnerServerMessage, { type: "runner:execute" }>;
type DiffJob = Extract<RunnerServerMessage, { type: "runner:diff" }>;

export async function executeJob(
  job: ExecuteJob,
  attachedRepos: string[],
  send: (message: RunnerClientMessage) => void,
): Promise<void> {
  try {
    const cwd = await prepareCwd(job, attachedRepos);
    const output = await runCommand(job, cwd, send);
    const files = cwd && (await isGitRepo(cwd)) ? await changedFiles(cwd) : [];
    const diff = cwd && (await isGitRepo(cwd)) ? await unifiedDiff(cwd) : { files: [], unified: "" };
    const guardrails = cwd ? evaluateWorktree(cwd, files) : undefined;
    send({
      type: "runner:complete",
      jobId: job.jobId,
      status: output.status,
      output: output.text,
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
  attachedRepos: string[],
  send: (message: RunnerClientMessage) => void,
): Promise<void> {
  try {
    const repoPath = resolveExistingRepo(job.repoPath, attachedRepos);
    if (!repoPath) throw new Error("No repository path is attached to this runner.");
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

function resolveExistingRepo(repoPath: string | null | undefined, attachedRepos: string[]): string | null {
  if (repoPath && existsSync(repoPath)) return repoPath;
  for (const attached of attachedRepos) {
    if (attached && existsSync(attached)) return attached;
  }
  return null;
}

async function prepareCwd(job: ExecuteJob, attachedRepos: string[]): Promise<string | null> {
  const repoPath = resolveExistingRepo(job.repoPath, attachedRepos);
  if (!repoPath) return null;
  if (!(await isGitRepo(repoPath))) return repoPath;
  if (!job.cardId || !job.branchName) return repoPath;
  const worktreePath = resolveWorktreePath(repoPath, job.worktreePath, job.cardId);
  return ensureWorktree(repoPath, job.branchName, worktreePath);
}

async function runCommand(
  job: ExecuteJob,
  cwd: string | null,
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
  return spawnCli(spec.command, spec.buildArgs(prompt), cwd, job.env ?? {}, job.jobId, send);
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
    job.env && Object.keys(job.env).length > 0 ? `Env keys: ${Object.keys(job.env).join(", ")}` : "No extra env vars.",
  ].join("\n");
  for (const part of text.split(/(\s+)/)) {
    send({ type: "runner:chunk", jobId: job.jobId, stream: "stdout", text: part });
  }
  return { status: "succeeded", text };
}

function spawnCli(
  command: string,
  args: string[],
  cwd: string | null,
  env: Record<string, string>,
  jobId: string,
  send: (message: RunnerClientMessage) => void,
): Promise<{ status: "succeeded" | "failed"; text: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: cwd && existsSync(cwd) ? cwd : undefined,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stdout += text;
      send({ type: "runner:chunk", jobId, stream: "stdout", text });
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stderr += text;
      send({ type: "runner:chunk", jobId, stream: "stderr", text });
    });
    child.on("error", (error) => reject(error));
    child.on("close", (code) => {
      if (code === 0) resolve({ status: "succeeded", text: stdout });
      else resolve({ status: "failed", text: (stderr || stdout || `${command} exited ${code ?? "unknown"}`).trim() });
    });
  });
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
