import { constants, readFileSync } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { spawn } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import {
  claudeAutoUnavailableAtStartup,
  claudeUsedAutoMode,
  createClaudeStreamParser,
  createSecretRedactor,
  detectCliCapabilities,
  parseExtraBlockedCommands,
  resolveStoredPermissionLevel,
  prepareCliJob,
  redactSecretValues,
  type AgentAdapter,
  type AgentRunInput,
  type AgentRunResult,
  type CliAgentSpec,
} from "@viocode/core";

function composeCliPrompt(input: AgentRunInput): string {
  const parts: string[] = [];
  if (input.instructions?.trim()) parts.push(input.instructions.trim());
  if (input.memories && input.memories.length > 0) {
    parts.push(`Relevant memories:\n${input.memories.map((item) => `- ${item}`).join("\n")}`);
  }
  parts.push(input.prompt);
  return parts.join("\n\n");
}

export async function commandOnPath(command: string, pathEnv = process.env.PATH ?? ""): Promise<boolean> {
  const suffixes = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    for (const suffix of suffixes) {
      try {
        await access(join(dir, `${command}${suffix}`), constants.X_OK);
        return true;
      } catch {
        continue;
      }
    }
  }
  return false;
}

function localRunnerConfig(): { permissions?: unknown; permissionsChosen?: unknown; blockedCommands?: unknown } {
  const home = process.env.HOME ?? homedir();
  const configHome = process.env.XDG_CONFIG_HOME?.trim() || (home ? join(home, ".config") : "");
  try {
    const raw = readFileSync(join(configHome, "viocode-runner", "config.json"), "utf8");
    return JSON.parse(raw) as { permissions?: unknown; permissionsChosen?: unknown; blockedCommands?: unknown };
  } catch {
    return {};
  }
}

function localPermissionMax(): string {
  return resolveStoredPermissionLevel(localRunnerConfig());
}

function localExtraBlockedCommands(): string[] {
  return parseExtraBlockedCommands(localRunnerConfig().blockedCommands);
}

export function createCliAdapter(
  spec: CliAgentSpec,
  exists: (command: string) => Promise<boolean> = commandOnPath,
): AgentAdapter {
  return {
    id: spec.id,
    label: spec.label,
    available: () => exists(spec.command),
    async run(input, sink) {
      if (!(await exists(spec.command))) {
        const hint =
          input.roomKind === "dm"
            ? "Install the CLI."
            : "Install the CLI, or use @mock in a channel or card room.";
        const message = `${spec.label} is not on PATH (looked for ${spec.command}). ${hint}`;
        sink.emit({ type: "error", message });
        return { status: "failed", output: message };
      }
      return await new Promise<AgentRunResult>((resolve) => {
        let settled = false;
        const finish = (result: AgentRunResult) => {
          if (settled) return;
          settled = true;
          resolve(result);
        };
        const prompt = composeCliPrompt(input);
        const capabilities = detectCliCapabilities(spec.command);
        const runOnce = (permissionModeAuto: boolean) => {
          const prepared = prepareCliJob({
            command: spec.command,
            prompt,
            serverEnv: input.env,
            localMax: localPermissionMax(),
            cardId: input.cardId,
            roomKind: input.roomKind ?? (input.cardId ? "card" : "channel"),
            cwd: input.cwd,
            toolsRoot: join(tmpdir(), "viocode-cli-tools"),
            capabilities: { ...capabilities, permissionModeAuto },
            extraBlockedCommands: localExtraBlockedCommands(),
          });
          const child = spawn(prepared.spawnCommand, prepared.args, {
            cwd: input.cwd,
            env: prepared.env,
            stdio: ["ignore", "pipe", "pipe"],
            signal: input.signal,
          });
          const stdoutRedactor = createSecretRedactor(prepared.secrets);
          const stderrRedactor = createSecretRedactor(prepared.secrets);
          const streamParser = spec.command === "claude" ? createClaudeStreamParser() : null;
          let stdout = "";
          let stderr = "";
          const emitStdout = (text: string) => {
            stdout += text;
            if (!streamParser) {
              sink.emit({ type: "token", text });
              return;
            }
            const progress = streamParser.push(text);
            if (!streamParser.streamed()) {
              if (!text.trimStart().startsWith("{")) sink.emit({ type: "token", text });
              return;
            }
            for (const item of progress) {
              sink.emit({ type: "status", status: "running", text: item.text });
            }
          };
          child.stdout.on("data", (chunk: Buffer) => {
            const text = stdoutRedactor.push(chunk.toString());
            if (!text) return;
            emitStdout(text);
          });
          child.stderr.on("data", (chunk: Buffer) => {
            const text = stderrRedactor.push(chunk.toString());
            if (!text) return;
            stderr += text;
          });
          child.on("error", (error) => {
            sink.emit({ type: "error", message: error.message });
            finish({ status: "failed", output: error.message });
          });
          child.on("close", (code) => {
            const stdoutTail = stdoutRedactor.flush();
            const stderrTail = stderrRedactor.flush();
            if (stdoutTail) emitStdout(stdoutTail);
            if (stderrTail) stderr += stderrTail;
            stdout = redactSecretValues(stdout, prepared.secrets);
            stderr = redactSecretValues(stderr, prepared.secrets);
            const parsed = streamParser?.finish(stdout);
            const output = parsed?.streamed ? redactSecretValues(parsed.output, prepared.secrets) : stdout;
            if (
              permissionModeAuto &&
              spec.command === "claude" &&
              claudeUsedAutoMode(prepared.args) &&
              claudeAutoUnavailableAtStartup({ stderr, stdout })
            ) {
              runOnce(false);
              return;
            }
            if (code === 0 && !parsed?.isError) finish({ status: "succeeded", output });
            else finish({ status: "failed", output: (stderr || output || `${spec.command} exited ${code ?? "unknown"}`).trim() });
          });
        };
        runOnce(capabilities.permissionModeAuto);
      });
    },
  };
}
