import { describe, expect, it } from "vitest";
import {
  fingerprintDiff,
  isCardBranch,
  isProtectedBranch,
  parseGitRemote,
  prepareGitPushEnv,
} from "../src/git-push.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

describe("git push helpers", () => {
  it("parses GitHub and Bitbucket remotes and fingerprints diffs", () => {
    expect(parseGitRemote("https://github.com/acme/app.git")).toEqual({
      provider: "github",
      host: "github.com",
      owner: "acme",
      repo: "app",
    });
    expect(parseGitRemote("git@bitbucket.org:acme/app.git")?.owner).toBe("acme");
    expect(parseGitRemote("https://user:secret@github.com/acme/app.git")?.repo).toBe("app");
    expect(fingerprintDiff("diff a")).toHaveLength(64);
    expect(isProtectedBranch("main", "main")).toBe(true);
    expect(isProtectedBranch("viocode/card-abc", "main")).toBe(false);
    expect(isCardBranch("viocode/card-abc", "abc")).toBe(true);
  });

  it("scopes credentials to the remote host and keeps the token out of git config values", async () => {
    const toolsRoot = await mkdtemp(path.join(tmpdir(), "viocode-push-env-"));
    try {
      const prepared = prepareGitPushEnv({
        toolsRoot,
        remoteUrl: "https://github.com/acme/app.git",
        token: "ghp_push_secret_value",
        provider: "github",
        baseEnv: { PATH: "/usr/bin" },
      });
      expect(prepared.env.GIT_CONFIG_KEY_0).toBe("credential.https://github.com.helper");
      expect(String(prepared.env.GIT_CONFIG_VALUE_0)).not.toContain("ghp_push_secret_value");
      expect(prepared.env.GITHUB_TOKEN).toBe("ghp_push_secret_value");
      const local = prepareGitPushEnv({
        toolsRoot,
        remoteUrl: "/tmp/bare.git",
        token: null,
        baseEnv: { PATH: "/usr/bin" },
      });
      expect(local.env.GITHUB_TOKEN).toBeUndefined();
      expect(local.secrets).toEqual([]);
    } finally {
      await rm(toolsRoot, { recursive: true, force: true });
    }
  });
});
