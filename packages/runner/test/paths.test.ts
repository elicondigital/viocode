import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectClis } from "../src/detect.js";
import { extraToolDirs, mergePath } from "../src/paths.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

describe("runner PATH helpers", () => {
  it("prepends user tool directories without duplicating PATH entries", () => {
    expect(mergePath("/usr/bin:/bin", ["/home/me/.local/bin", "/usr/bin"])).toBe("/home/me/.local/bin:/usr/bin:/bin");
  });

  it("finds a CLI installed in ~/.local/bin when PATH is minimal", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "viocode-runner-home-"));
    tempDirs.push(home);
    const bin = path.join(home, ".local", "bin");
    await mkdir(bin, { recursive: true });
    const claude = path.join(bin, "claude");
    await writeFile(claude, "#!/bin/sh\nexit 0\n");
    await chmod(claude, 0o755);

    const extras = extraToolDirs(home, "linux");
    expect(extras).toContain(bin);
    const detected = await detectClis(mergePath("/usr/bin:/bin", extras));
    expect(detected.claude).toBe(true);
  });
});
