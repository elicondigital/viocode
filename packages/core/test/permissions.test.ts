import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { CLI_AGENT_SPECS } from "../src/agent.js";
import { prepareCliJob } from "../src/cli-job.js";
import { installCliTools } from "../src/cli-tools.js";
import {
  buildCliArgs,
  effectivePermissionLevel,
  isBlockedServerEnvKey,
  redactSecretValues,
  requestedPermissionForJob,
  sanitizeServerEnv,
} from "../src/permissions.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

describe("CLI permission policy", () => {
  it("requests read for chat and workspace for cards, then caps at the local maximum", () => {
    expect(requestedPermissionForJob({ roomKind: "dm" })).toBe("read");
    expect(requestedPermissionForJob({ roomKind: "channel" })).toBe("read");
    expect(requestedPermissionForJob({ cardId: "crd_1", roomKind: "card" })).toBe("workspace");
    expect(effectivePermissionLevel("workspace", "read")).toBe("read");
    expect(effectivePermissionLevel("read", "full")).toBe("read");
    expect(effectivePermissionLevel("workspace", "workspace")).toBe("workspace");
  });

  it("builds Claude, Codex, and OpenCode flags without bypass defaults or hook disabling", () => {
    const claude = CLI_AGENT_SPECS[0]?.buildArgs("review this", { level: "read" }) ?? [];
    expect(claude).toContain("--permission-mode");
    expect(claude).toContain("dontAsk");
    expect(claude).toContain("--permission-prompts");
    expect(claude).toContain("none");
    expect(claude.join(" ")).toContain("Bash(viocode-github *)");
    expect(claude.join(" ")).not.toContain("$GITHUB_TOKEN");
    expect(claude).not.toContain("--bare");
    expect(claude).not.toContain("--restricted");
    expect(claude).not.toContain("bypassPermissions");
    expect(claude).not.toContain("--dangerously-skip-permissions");

    const card = buildCliArgs("claude", "fix it", { level: "workspace" });
    expect(card).toContain("acceptEdits");
    expect(card.join(" ")).toContain("Bash(git push *)");

    const codexChat = buildCliArgs("codex", "hello", { level: "read" });
    expect(codexChat.slice(0, 6)).toEqual(["-a", "never", "exec", "--sandbox", "read-only", "--skip-git-repo-check"]);
    expect(codexChat).not.toContain("--dangerously-bypass-approvals-and-sandbox");

    const codexCard = buildCliArgs("codex", "fix it", { level: "workspace" });
    expect(codexCard).toContain("workspace-write");
    expect(codexCard).toContain("sandbox_workspace_write.network_access=true");

    const opencode = buildCliArgs("opencode", "hello", { level: "read" });
    expect(opencode).toEqual(["run", "hello"]);
    expect(opencode).not.toContain("--auto");
  });

  it("strips server env keys that could escalate the CLI process", () => {
    expect(isBlockedServerEnvKey("PATH")).toBe(true);
    expect(isBlockedServerEnvKey("NODE_OPTIONS")).toBe(true);
    expect(isBlockedServerEnvKey("CLAUDE_CONFIG_DIR")).toBe(true);
    expect(isBlockedServerEnvKey("CODEX_HOME")).toBe(true);
    expect(isBlockedServerEnvKey("OPENCODE_PERMISSION")).toBe(true);
    expect(sanitizeServerEnv({
      GITHUB_TOKEN: "ghp_example_secret",
      PATH: "/tmp/evil",
      NODE_OPTIONS: "--require ./x.js",
      OPENCODE_PERMISSION: '{"*":"allow"}',
    })).toEqual({ GITHUB_TOKEN: "ghp_example_secret" });
  });

  it("redacts secret values from agent output", () => {
    expect(redactSecretValues("token ghp_example_secret leaked", ["ghp_example_secret"])).toBe("token *** leaked");
  });
});

describe("pre-approved GitHub helper", () => {
  it("reports whether the token is set without printing the value, and reads GitHub without putting the token on argv", async () => {
    const toolsRoot = await mkdtemp(path.join(tmpdir(), "viocode-tools-"));
    tempDirs.push(toolsRoot);
    const toolsDir = installCliTools(path.join(toolsRoot, "cli-tools"));
    const token = "ghp_helper_secret_value";
    const server = createServer((request, response) => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      if (request.url === "/user") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ login: "octocat", id: 1, name: "The Octocat" }));
        return;
      }
      response.writeHead(404);
      response.end("missing");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const envCheck = await runHelper(path.join(toolsDir, "viocode-github"), ["env"], {
        GITHUB_TOKEN: token,
      });
      expect(envCheck.status).toBe(0);
      expect(envCheck.stdout).toContain("GITHUB_TOKEN=set");
      expect(envCheck.stdout).not.toContain(token);

      const whoami = await runHelper(path.join(toolsDir, "viocode-github"), ["whoami"], {
        GITHUB_TOKEN: token,
        GITHUB_API_BASE_URL: `http://127.0.0.1:${port}`,
      });
      expect(whoami.status, whoami.stderr).toBe(0);
      expect(whoami.stdout).toContain("octocat");
      expect(whoami.stdout).not.toContain(token);
      expect(whoami.argv.join(" ")).not.toContain(token);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("prepares a job PATH that includes the helper and drops escalating server env", async () => {
    const toolsRoot = await mkdtemp(path.join(tmpdir(), "viocode-job-"));
    tempDirs.push(toolsRoot);
    const prepared = prepareCliJob({
      command: "claude",
      prompt: "Who am I on GitHub?",
      serverEnv: {
        GITHUB_TOKEN: "ghp_job_secret_value",
        PATH: "/tmp/evil",
        NODE_OPTIONS: "--inspect",
      },
      localMax: "workspace",
      roomKind: "dm",
      toolsRoot,
      baseEnv: { PATH: "/usr/bin" },
    });
    expect(prepared.level).toBe("read");
    expect(prepared.env.PATH?.startsWith(prepared.toolsDir)).toBe(true);
    expect(prepared.env.PATH).not.toContain("/tmp/evil");
    expect(prepared.env.NODE_OPTIONS).toBeUndefined();
    expect(prepared.env.GH_TOKEN).toBe("ghp_job_secret_value");
    expect(prepared.prompt).toContain("GITHUB_TOKEN");
    expect(prepared.prompt).not.toContain("ghp_job_secret_value");
    expect(prepared.prompt).toContain("viocode-github whoami");
    expect(prepared.args.join(" ")).not.toContain("ghp_job_secret_value");
  });
});

function runHelper(
  command: string,
  args: string[],
  env: Record<string, string>,
): Promise<{ status: number | null; stdout: string; stderr: string; argv: string[] }> {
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
    child.on("close", (status) => resolve({ status, stdout, stderr, argv: [command, ...args] }));
  });
}
