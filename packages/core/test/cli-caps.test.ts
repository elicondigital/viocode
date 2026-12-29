import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearCliCapabilityCache, detectClaudeSandboxAvailable, detectCliCapabilities } from "../src/cli-caps.js";
import { buildCliArgs } from "../src/permissions.js";

const tempDirs: string[] = [];

afterEach(async () => {
  clearCliCapabilityCache();
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

describe("CLI capability detection", () => {
  it("reads Codex exec help for --skip-git-repo-check and top-level help for approval flags", async () => {
    const bin = await mkdtemp(path.join(tmpdir(), "viocode-codex-help-"));
    tempDirs.push(bin);
    const script = path.join(bin, "codex");
    await writeFile(
      script,
      `#!/usr/bin/env node
const args = process.argv.slice(2).join(" ");
if (args === "--help") {
  process.stdout.write("Usage: codex\\n  -a, --ask-for-approval <APPROVAL_POLICY>\\n  -s, --sandbox <SANDBOX_MODE>\\n");
  process.exit(0);
}
if (args === "exec --help") {
  process.stdout.write("Usage: codex exec\\n  -s, --sandbox <SANDBOX_MODE>\\n      --skip-git-repo-check\\n");
  process.exit(0);
}
process.exit(1);
`,
    );
    await chmod(script, 0o755);
    const caps = detectCliCapabilities("codex", `${bin}${path.delimiter}${path.dirname(process.execPath)}`);
    expect(caps.codexAskForApproval).toBe(true);
    expect(caps.skipGitRepoCheck).toBe(true);
    expect(buildCliArgs("codex", "hello", { level: "read", cwdIsScratch: true, capabilities: caps })).toContain(
      "--skip-git-repo-check",
    );
  });

  it("detects Claude flags from claude --help", async () => {
    const bin = await mkdtemp(path.join(tmpdir(), "viocode-claude-help-"));
    tempDirs.push(bin);
    const script = path.join(bin, "claude");
    await writeFile(
      script,
      `#!/usr/bin/env node
process.stdout.write("--permission-mode --permission-prompts --allowedTools --disallowedTools --settings <file-or-json>\\n");
`,
    );
    await chmod(script, 0o755);
    expect(detectCliCapabilities("claude", `${bin}${path.delimiter}${path.dirname(process.execPath)}`)).toEqual({
      permissionMode: true,
      permissionPrompts: true,
      allowedTools: true,
      disallowedTools: true,
      settings: true,
      streamJson: false,
      verbose: false,
      permissionModeAuto: false,
      sandboxAvailable: detectClaudeSandboxAvailable(`${bin}${path.delimiter}${path.dirname(process.execPath)}`),
      codexAskForApproval: false,
      skipGitRepoCheck: false,
    });
  });

  it("detects auto only from the --permission-mode choices", async () => {
    const { permissionModeChoicesIncludeAuto } = await import("../src/cli-caps.js");
    expect(permissionModeChoicesIncludeAuto('--permission-mode <mode>  choices: "default", "acceptEdits", "auto", "dontAsk"')).toBe(true);
    expect(permissionModeChoicesIncludeAuto("--permission-mode --allowedTools\nAutomatically runs tools")).toBe(false);
    expect(permissionModeChoicesIncludeAuto("auto mode is mentioned without the flag")).toBe(false);
  });

  it("falls back when help cannot be read and does not cache that failure", async () => {
    const bin = await mkdtemp(path.join(tmpdir(), "viocode-codex-later-"));
    tempDirs.push(bin);
    const nodePath = path.dirname(process.execPath);
    const missing = detectCliCapabilities("codex", `${bin}${path.delimiter}${nodePath}`);
    expect(missing.skipGitRepoCheck).toBe(true);
    expect(missing.codexAskForApproval).toBe(true);

    const script = path.join(bin, "codex");
    await writeFile(
      script,
      `#!/usr/bin/env node
const args = process.argv.slice(2).join(" ");
if (args === "--help") {
  process.stdout.write("-a, --ask-for-approval\\n");
  process.exit(0);
}
if (args === "exec --help") {
  process.stdout.write("--sandbox\\n");
  process.exit(0);
}
process.exit(1);
`,
    );
    await chmod(script, 0o755);
    const later = detectCliCapabilities("codex", `${bin}${path.delimiter}${nodePath}`);
    expect(later.codexAskForApproval).toBe(true);
    expect(later.skipGitRepoCheck).toBe(false);
  });
});
