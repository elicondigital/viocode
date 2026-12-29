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
});
