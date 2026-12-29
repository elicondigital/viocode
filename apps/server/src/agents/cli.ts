import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { spawn } from "node:child_process";
import type { AgentAdapter, AgentRunInput, AgentRunResult, CliAgentSpec } from "@viocode/core";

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
        const child = spawn(spec.command, spec.buildArgs(prompt), {
          cwd: input.cwd,
          env: { ...process.env, ...input.env },
          stdio: ["ignore", "pipe", "pipe"],
          signal: input.signal,
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
          const text = chunk.toString();
          stdout += text;
          sink.emit({ type: "token", text });
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        child.on("error", (error) => {
          sink.emit({ type: "error", message: error.message });
          finish({ status: "failed", output: error.message });
        });
        child.on("close", (code) => {
          if (code === 0) finish({ status: "succeeded", output: stdout });
          else finish({ status: "failed", output: (stderr || stdout || `${spec.command} exited ${code ?? "unknown"}`).trim() });
        });
      });
    },
  };
}
