import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { conservativeCliCapabilities } from "../src/cli-caps.js";
import { prepareCliJob } from "../src/cli-job.js";
import { defaultCliToolsDir, installCliTools } from "../src/cli-tools.js";
import { buildCliArgs, opencodePermissionJson, permissionPromptSection } from "../src/permissions.js";
import {
  blockedCommandsForJob,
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
    expect(prompt).toContain("overrides user-level files such as ~/.claude/CLAUDE.md");
    expect(prompt).toContain("Claude Task or Agent");
    expect(prompt).toContain("hc, herdr, tmux, or screen");
    expect(prompt).toContain("This runner also blocks: zellij");
    expect(sessionBoundaryPrompt()).not.toContain("mx-rev-server");
  });

  it("denies known session tools on Claude without removing Task or Agent", () => {
    const args = buildCliArgs("claude", "fix it", {
      level: "full",
      capabilities: caps,
      extraBlockedCommands: ["zellij"],
    });
    const joined = args.join(" ");
    expect(joined).toContain("Bash(hc *)");
    expect(joined).toContain("Bash(*/hc *)");
    expect(joined).toContain("Bash(tmux *)");
    expect(joined).toContain("Bash(screen *)");
    expect(joined).toContain("Bash(herdr *)");
    expect(joined).toContain("Bash(claude *)");
    expect(joined).toContain("Bash(codex *)");
    expect(joined).toContain("Bash(opencode *)");
    expect(joined).toContain("Bash(zellij *)");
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
    expect(parsed.bash["npm *"]).toBeUndefined();
  });

  it("ignores reserved or unsafe extra command names", () => {
    expect(parseExtraBlockedCommands(["zellij", "npm", "../hc", "hc run", "tmux"])).toEqual(["zellij", "tmux"]);
    expect(blockedCommandsForJob(["zellij", "docker"])).toContain("zellij");
    expect(blockedCommandsForJob(["docker"])).not.toContain("docker");
  });

  it("installs PATH shims that refuse blocked commands and leave other commands alone", async () => {
    const toolsRoot = await mkdtemp(path.join(tmpdir(), "viocode-session-guard-"));
    tempDirs.push(toolsRoot);
    const toolsDir = installCliTools(defaultCliToolsDir(toolsRoot));
    const shimsDir = defaultCliShimsDir(toolsRoot);
    installBlockedCommandShims(shimsDir, ["zellij"]);
    const blocked = await run(path.join(shimsDir, "hc"), ["run", "--bg"]);
    expect(blocked.status).toBe(127);
    expect(blocked.stderr).toMatch(/stay inside this run/);
    const extra = await run(path.join(shimsDir, "zellij"), []);
    expect(extra.status).toBe(127);
    const helper = await run(path.join(toolsDir, "viocode-github"), ["env"], { GITHUB_TOKEN: "" });
    expect(helper.status).toBe(0);
  });

  it("prepares a job that starts the real CLI by absolute path and shadows blocked names on PATH", async () => {
    const toolsRoot = await mkdtemp(path.join(tmpdir(), "viocode-session-job-"));
    tempDirs.push(toolsRoot);
    const bin = await mkdtemp(path.join(tmpdir(), "viocode-session-bin-"));
    tempDirs.push(bin);
    const fake = path.join(bin, "claude");
    await writeFakeCli(fake);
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
    expect(prepared.spawnCommand).toBe(resolveCommandPath("claude", bin));
    expect(prepared.env.PATH?.startsWith(prepared.shimsDir)).toBe(true);
    expect(prepared.prompt).toContain("overrides user-level files");
    expect(prepared.args.join(" ")).toContain("Bash(zellij *)");
    const jobPath = `${prepared.env.PATH ?? ""}${path.delimiter}${process.env.PATH ?? ""}`;
    const nested = await run("claude", ["-p", "hello"], { PATH: jobPath });
    expect(nested.status).toBe(127);
    expect(nested.stderr).toMatch(/stay inside this run/);
    const parent = await run(prepared.spawnCommand, ["-p", "hello"], { PATH: jobPath });
    expect(parent.status).toBe(0);
    expect(parent.stdout).toContain("real-cli");
  });

  it("sets OpenCode deny rules in both permission env formats", async () => {
    const toolsRoot = await mkdtemp(path.join(tmpdir(), "viocode-session-opencode-"));
    tempDirs.push(toolsRoot);
    const prepared = prepareCliJob({
      command: "opencode",
      prompt: "fix the card",
      localMax: "full",
      cardId: "crd_1",
      roomKind: "card",
      toolsRoot,
      baseEnv: { PATH: "/usr/bin" },
    });
    expect(prepared.env.OPENCODE_PERMISSION).toContain("\"hc *\":\"deny\"");
    expect(prepared.env.OPENCODE_CONFIG_CONTENT).toContain("\"resource\":\"hc *\"");
    expect(prepared.env.OPENCODE_PERMISSION).toContain("\"*\":\"allow\"");
  });
});

async function writeFakeCli(file: string): Promise<void> {
  const { writeFile, chmod } = await import("node:fs/promises");
  await writeFile(file, "#!/usr/bin/env node\nprocess.stdout.write('real-cli\\n');\n");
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
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}
