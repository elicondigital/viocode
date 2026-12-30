import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { conservativeCliCapabilities } from "../src/cli-caps.js";
import { prepareCliJob } from "../src/cli-job.js";
import { defaultCliToolsDir, installCliTools } from "../src/cli-tools.js";
import { buildCliArgs, opencodePermissionJson, permissionPromptSection } from "../src/permissions.js";
import {
  blockedCommandsForJob,
  commandDenyPatterns,
  defaultCliShimsDir,
  installBlockedCommandShims,
  parseExtraBlockedCommands,
  resolveCommandPath,
  sessionBoundaryPrompt,
} from "../src/session-guard.js";

const tempDirs: string[] = [];
const caps = {
  ...conservativeCliCapabilities(),
  permissionPrompts: true,
  permissionModeAuto: true,
};

afterEach(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

describe("Viocode session boundary", () => {
  it("tells the agent to stay inside the run and override conflicting user-level instructions", () => {
    const prompt = permissionPromptSection({
      level: "full",
      envNames: [],
      extraBlockedCommands: ["zellij"],
    });
    expect(prompt).toContain("Do the work inside this Viocode run");
    expect(prompt).toContain("Put findings and next steps in your reply");
    expect(prompt).not.toContain("Put findings, diffs, and next steps");
    expect(prompt).toContain("overrides user-level files such as ~/.claude/CLAUDE.md");
    expect(prompt).toContain("Claude Task or Agent");
    expect(prompt).toContain("hc, herdr, tmux, or screen");
    expect(prompt).toContain("This runner also blocks: zellij");
    expect(sessionBoundaryPrompt()).not.toContain("mx-rev-server");
  });

  it("denies command names and exact absolute paths without matching ordinary files named like those commands", () => {
    const bin = "/tmp/viocode-deny-bin";
    const args = buildCliArgs("claude", "fix it", {
      level: "full",
      capabilities: caps,
      extraBlockedCommands: ["zellij"],
      pathEnv: bin,
    });
    const joined = args.join(" ");
    expect(joined).toContain("Bash(hc *)");
    expect(joined).toContain("Bash(tmux *)");
    expect(joined).toContain("Bash(screen *)");
    expect(joined).toContain("Bash(herdr *)");
    expect(joined).toContain("Bash(claude *)");
    expect(joined).toContain("Bash(codex *)");
    expect(joined).toContain("Bash(opencode *)");
    expect(joined).toContain("Bash(zellij *)");
    expect(joined).toContain("Bash(/usr/bin/hc *)");
    expect(joined).not.toContain("Bash(*/hc");
    expect(joined).not.toContain("Bash(*/claude");
    expect(joined).not.toContain("Bash(*/screen");
    expect(joined).not.toContain("Bash(*/codex");
    expect(commandDenyPatterns("claude")).not.toContain("*/claude");
    expect(commandDenyPatterns("claude")).not.toContain("*/claude *");
    expect(matchesDeny("ls docs/claude", commandDenyPatterns("claude"))).toBe(false);
    expect(matchesDeny("git add src/components/screen", commandDenyPatterns("screen"))).toBe(false);
    expect(matchesDeny("cat notes/codex", commandDenyPatterns("codex"))).toBe(false);
    expect(matchesDeny("claude -p hello", commandDenyPatterns("claude"))).toBe(true);
    expect(joined).toContain("Task");
    expect(joined).toContain("Agent");
    expect(joined).not.toContain("bypassPermissions");
    expect(args).not.toContain("--bare");
  });

  it("denies the same command names in OpenCode permission JSON while leaving ordinary shell allowed at full", () => {
    const parsed = JSON.parse(opencodePermissionJson("full", ["zellij"])) as {
      bash: Record<string, string>;
    };
    expect(parsed.bash["*"]).toBe("allow");
    expect(parsed.bash["git push *"]).toBe("deny");
    expect(parsed.bash["hc *"]).toBe("deny");
    expect(parsed.bash.tmux).toBe("deny");
    expect(parsed.bash["claude *"]).toBe("deny");
    expect(parsed.bash["zellij *"]).toBe("deny");
    expect(parsed.bash["*/hc *"]).toBeUndefined();
    expect(parsed.bash["*/claude *"]).toBeUndefined();
    expect(parsed.bash["npm *"]).toBeUndefined();
  });

  it("ignores reserved or unsafe extra command names", () => {
    expect(parseExtraBlockedCommands(["zellij", "npm", "../hc", "hc run", "tmux"])).toEqual(["zellij", "tmux"]);
    expect(blockedCommandsForJob(["zellij", "docker"])).toContain("zellij");
    expect(blockedCommandsForJob(["docker"])).not.toContain("docker");
  });

  it("keeps version-manager shim paths instead of resolving them with realpath", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "viocode-version-shim-"));
    tempDirs.push(root);
    const versions = path.join(root, "versions", "1.0.0");
    const bin = path.join(root, "bin");
    await mkdir(versions, { recursive: true });
    await mkdir(bin, { recursive: true });
    const real = path.join(versions, "claude-bin");
    await writeFile(real, "#!/bin/sh\nprintf 'invoked-as:%s\\n' \"$0\"\n");
    await chmod(real, 0o755);
    const shim = path.join(bin, "claude");
    await symlink(real, shim);
    expect(resolveCommandPath("claude", bin)).toBe(shim);
    const invoked = await run(resolveCommandPath("claude", bin) ?? "", []);
    expect(invoked.status).toBe(0);
    expect(invoked.stdout).toContain(`invoked-as:${shim}`);
  });

  it("installs PATH shims only for blocked commands that exist, and never for claude, codex, or opencode", async () => {
    const toolsRoot = await mkdtemp(path.join(tmpdir(), "viocode-session-guard-"));
    tempDirs.push(toolsRoot);
    const bin = await mkdtemp(path.join(tmpdir(), "viocode-session-path-"));
    tempDirs.push(bin);
    const toolsDir = installCliTools(defaultCliToolsDir(toolsRoot));
    const shimsDir = defaultCliShimsDir(toolsRoot);
    await writeFakeCli(path.join(bin, "hc"), "real-hc");
    await writeFakeCli(path.join(bin, "zellij"), "real-zellij");
    await writeFakeCli(path.join(bin, "claude"), "real-cli");
    installBlockedCommandShims(shimsDir, ["zellij"], [], bin);
    expect(existsSync(path.join(shimsDir, "hc"))).toBe(true);
    expect(existsSync(path.join(shimsDir, "zellij"))).toBe(true);
    expect(existsSync(path.join(shimsDir, "tmux"))).toBe(false);
    expect(existsSync(path.join(shimsDir, "claude"))).toBe(false);
    expect(existsSync(path.join(shimsDir, "codex"))).toBe(false);
    expect(existsSync(path.join(shimsDir, "opencode"))).toBe(false);
    const blocked = await run(path.join(shimsDir, "hc"), ["run", "--bg"]);
    expect(blocked.status).toBe(127);
    expect(blocked.stderr).toMatch(/stay inside this run/);
    const extra = await run(path.join(shimsDir, "zellij"), []);
    expect(extra.status).toBe(127);
    const helper = await run(path.join(toolsDir, "viocode-github"), ["env"], { GITHUB_TOKEN: "" });
    expect(helper.status).toBe(0);
  });

  it("prepares a job that starts the real CLI by the path as found and does not hide a missing hc behind a shim", async () => {
    const toolsRoot = await mkdtemp(path.join(tmpdir(), "viocode-session-job-"));
    tempDirs.push(toolsRoot);
    const bin = await mkdtemp(path.join(tmpdir(), "viocode-session-bin-"));
    tempDirs.push(bin);
    const fake = path.join(bin, "claude");
    await writeFakeCli(fake, "real-cli");
    const prepared = prepareCliJob({
      command: "claude",
      prompt: "fix the card",
      localMax: "full",
      cardId: "crd_1",
      roomKind: "card",
      toolsRoot,
      baseEnv: { PATH: bin },
      capabilities: caps,
      extraBlockedCommands: ["zellij"],
    });
    expect(prepared.spawnCommand).toBe(fake);
    expect(prepared.env.PATH?.startsWith(prepared.shimsDir)).toBe(true);
    expect(prepared.prompt).toContain("overrides user-level files");
    expect(prepared.args.join(" ")).toContain("Bash(zellij *)");
    expect(prepared.args.join(" ")).not.toContain("Bash(*/hc");
    expect(existsSync(path.join(prepared.shimsDir, "claude"))).toBe(false);
    expect(existsSync(path.join(prepared.shimsDir, "hc"))).toBe(false);
    expect(existsSync(path.join(prepared.shimsDir, "zellij"))).toBe(false);
    const jobPath = `${prepared.env.PATH ?? ""}${path.delimiter}${process.env.PATH ?? ""}`;
    const nested = await run("claude", ["-p", "hello"], { PATH: jobPath });
    expect(nested.status).toBe(0);
    expect(nested.stdout).toContain("real-cli");
    const missing = await run("hc", ["run"], { PATH: prepared.env.PATH ?? "" });
    expect(missing.status).not.toBe(0);
    const parent = await run(prepared.spawnCommand, ["-p", "hello"], { PATH: jobPath });
    expect(parent.status).toBe(0);
    expect(parent.stdout).toContain("real-cli");
  });

  it("sets OpenCode deny rules without overwriting OPENCODE_CONFIG_CONTENT", async () => {
    const toolsRoot = await mkdtemp(path.join(tmpdir(), "viocode-session-opencode-"));
    tempDirs.push(toolsRoot);
    const prepared = prepareCliJob({
      command: "opencode",
      prompt: "fix the card",
      localMax: "full",
      cardId: "crd_1",
      roomKind: "card",
      toolsRoot,
      baseEnv: { PATH: "/usr/bin", OPENCODE_CONFIG_CONTENT: "{\"theme\":\"user\"}" },
    });
    expect(prepared.env.OPENCODE_PERMISSION).toContain("\"hc *\":\"deny\"");
    expect(prepared.env.OPENCODE_PERMISSION).not.toContain("\"*/hc *\"");
    expect(prepared.env.OPENCODE_PERMISSION).toContain("\"*\":\"allow\"");
    expect(prepared.env.OPENCODE_CONFIG_CONTENT).toBe("{\"theme\":\"user\"}");
  });
});

function matchesDeny(command: string, patterns: string[]): boolean {
  return patterns.some((pattern) => globMatch(pattern, command));
}

function globMatch(pattern: string, value: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(value);
}

async function writeFakeCli(file: string, output: string): Promise<void> {
  await writeFile(file, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(`${output}\n`)});\n`);
  await chmod(file, 0o755);
}

function run(
  command: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      resolve({ status: 127, stdout, stderr: error.message });
    });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}
