import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadRunnerConfig } from "../src/config.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

describe("runner config files", () => {
  it("loads server, repo, name, and token from the config directory", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "viocode-runner-config-"));
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "config.json"),
      JSON.stringify({ server: "http://127.0.0.1:8787", repo: "/tmp/repo", name: "laptop" }),
    );
    await writeFile(path.join(dir, "token"), "secret-token\n");
    expect(loadRunnerConfig(dir)).toEqual({
      server: "http://127.0.0.1:8787",
      repo: "/tmp/repo",
      name: "laptop",
      token: "secret-token",
    });
  });

  it("loads allowed folders from config", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "viocode-runner-config-"));
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "config.json"), JSON.stringify({ server: "http://127.0.0.1:8787", allow: ["/tmp/Projects"] }));
    expect(loadRunnerConfig(dir).allow).toEqual(["/tmp/Projects"]);
  });

  it("loads and saves the local permission maximum", async () => {
    const { savePermissionLevel, permissionLevelFromConfig, addAllowedFolder } = await import("../src/config.js");
    const dir = await mkdtemp(path.join(tmpdir(), "viocode-runner-config-"));
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "config.json"), JSON.stringify({ server: "http://127.0.0.1:8787", allow: ["/tmp/Projects"], permissions: "read" }));
    expect(permissionLevelFromConfig(loadRunnerConfig(dir))).toBe("read");
    expect(savePermissionLevel(dir, "workspace")).toBe("workspace");
    expect(loadRunnerConfig(dir).permissions).toBe("workspace");
    expect(loadRunnerConfig(dir).permissionsChosen).toBe(true);
    const extra = await mkdtemp(path.join(tmpdir(), "viocode-allow-folder-"));
    tempDirs.push(extra);
    addAllowedFolder(dir, extra);
    expect(loadRunnerConfig(dir).permissions).toBe("workspace");
  });

  it("migrates the installer-written workspace default to full", async () => {
    const { permissionLevelFromConfig } = await import("../src/config.js");
    const dir = await mkdtemp(path.join(tmpdir(), "viocode-runner-config-"));
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "config.json"), JSON.stringify({ server: "http://127.0.0.1:8787", permissions: "workspace" }));
    expect(permissionLevelFromConfig(loadRunnerConfig(dir))).toBe("full");
  });

  it("loads, saves, and preserves extra blocked commands", async () => {
    const { addBlockedCommand, extraBlockedCommandsFromConfig, removeBlockedCommand, savePermissionLevel } = await import("../src/config.js");
    const dir = await mkdtemp(path.join(tmpdir(), "viocode-runner-blocked-"));
    tempDirs.push(dir);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "config.json"), JSON.stringify({ server: "http://127.0.0.1:8787", allow: ["/tmp/Projects"] }));
    expect(addBlockedCommand(dir, "zellij")).toEqual(["zellij"]);
    expect(extraBlockedCommandsFromConfig(loadRunnerConfig(dir))).toEqual(["zellij"]);
    savePermissionLevel(dir, "full");
    expect(loadRunnerConfig(dir).blockedCommands).toEqual(["zellij"]);
    expect(removeBlockedCommand(dir, "zellij")).toEqual([]);
    expect(loadRunnerConfig(dir).blockedCommands).toBeUndefined();
    expect(() => addBlockedCommand(dir, "npm")).toThrow(/cannot be blocked/);
    expect(() => removeBlockedCommand(dir, "hc")).toThrow(/blocked by default/);
  });
});
