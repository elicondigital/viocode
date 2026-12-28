import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export interface CheckResult {
  ok: boolean;
  output: string;
}

export function splitCommand(command: string): { file: string; args: string[] } | null {
  const parts = command.match(/"([^"]*)"|'([^']*)'|[^\s]+/g);
  if (!parts || parts.length === 0) return null;
  const [file, ...rest] = parts.map((part) => {
    if ((part.startsWith('"') && part.endsWith('"')) || (part.startsWith("'") && part.endsWith("'"))) {
      return part.slice(1, -1);
    }
    return part;
  });
  if (!file) return null;
  return { file, args: rest };
}

export async function runProcessCheck(command: string, cwd: string): Promise<CheckResult> {
  const parsed = splitCommand(command);
  if (!parsed) return { ok: false, output: "Empty command." };
  try {
    const { stdout, stderr } = await exec(parsed.file, parsed.args, {
      cwd,
      timeout: 15 * 60_000,
      maxBuffer: 1_000_000,
    });
    return { ok: true, output: `${stdout}${stderr}`.trim() };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; message?: string };
    const output = `${failed.stdout ?? ""}${failed.stderr ?? ""}`.trim() || failed.message || "Check failed.";
    return { ok: false, output };
  }
}
