import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { CLI_AGENT_SPECS } from "../src/agent.js";
import { conservativeCliCapabilities } from "../src/cli-caps.js";
import { prepareCliJob } from "../src/cli-job.js";
import { installCliTools } from "../src/cli-tools.js";
import {
  buildCliArgs,
  createSecretRedactor,
  claudeAutoUnavailableAtStartup,
  detectPermissionDenial,
  effectivePermissionLevel,
  isBlockedServerEnvKey,
  permissionDenialHint,
  redactSecretValues,
  requestedPermissionForJob,
  resolveStoredPermissionLevel,
  sanitizeServerEnv,
  secretValuesFromEnv,
} from "../src/permissions.js";

const tempDirs: string[] = [];
const caps = {
  ...conservativeCliCapabilities(),
  permissionPrompts: true,
};

afterEach(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

describe("CLI permission policy", () => {
  it("caps chat at read even if the server asks for more, and lets local full apply to cards", () => {
    expect(requestedPermissionForJob({ roomKind: "dm", requested: "full" })).toBe("read");
    expect(effectivePermissionLevel({ roomKind: "dm", requested: "full", localMax: "full" })).toBe("read");
    expect(effectivePermissionLevel({ roomKind: "channel", requested: "workspace", localMax: "workspace" })).toBe("read");
    expect(requestedPermissionForJob({ cardId: "crd_1", roomKind: "card" })).toBe("full");
    expect(effectivePermissionLevel({ cardId: "crd_1", roomKind: "card", requested: "full", localMax: "full" })).toBe("full");
    expect(effectivePermissionLevel({ cardId: "crd_1", roomKind: "card", requested: "workspace", localMax: "full" })).toBe("workspace");
    expect(effectivePermissionLevel({ cardId: "crd_1", requested: "read", localMax: "full" })).toBe("read");
    expect(effectivePermissionLevel({ cardId: "crd_1", requested: "workspace", localMax: "workspace" })).toBe("workspace");
    expect(effectivePermissionLevel({ cardId: "crd_1", localMax: "read" })).toBe("read");
    expect(effectivePermissionLevel({ cardId: "crd_1", localMax: "full" })).toBe("full");
  });

  it("treats a missing or installer-written workspace default as the new full card level", () => {
    expect(resolveStoredPermissionLevel(undefined)).toBe("full");
    expect(resolveStoredPermissionLevel({ permissions: "workspace" })).toBe("full");
    expect(resolveStoredPermissionLevel({ permissions: "workspace", permissionsChosen: true })).toBe("workspace");
    expect(resolveStoredPermissionLevel({ permissions: "read" })).toBe("read");
    expect(resolveStoredPermissionLevel({ permissions: "full" })).toBe("full");
  });

  it("builds Claude, Codex, and OpenCode flags without bypass defaults or hook disabling", () => {
    const claude = buildCliArgs("claude", "review this", { level: "read", capabilities: caps });
    expect(claude).toContain("--permission-mode");
    expect(claude).toContain("dontAsk");
    expect(claude.join(" ")).toContain("Bash(cat *)");
    expect(claude.join(" ")).toContain("Bash(grep *)");
    expect(claude.join(" ")).not.toMatch(/allowedTools [^ ]*Bash,/);
    expect(claude.join(" ")).not.toContain("auto");
    expect(claude.join(" ")).toContain("WebSearch");
    expect(claude.join(" ")).toContain("WebFetch");
    expect(claude.join(" ")).toContain("Read");
    expect(claude.join(" ")).not.toContain("$GITHUB_TOKEN");
    expect(claude.join(" ")).not.toContain("sandbox");
    expect(claude.join(" ")).not.toContain("Bash(find *)");
    expect(claude.join(" ")).not.toContain("Bash(git branch *)");
    expect(claude).not.toContain("--bare");
    expect(claude).not.toContain("--restricted");
    expect(claude).not.toContain("bypassPermissions");

    const older = buildCliArgs("claude", "review this", {
      level: "read",
      capabilities: { ...caps, permissionPrompts: false },
    });
    expect(older).not.toContain("--permission-prompts");

    const card = buildCliArgs("claude", "fix it", { level: "workspace", capabilities: caps });
    expect(card).toContain("acceptEdits");
    expect(card.join(" ")).toContain("Bash(npm *)");
    expect(card.join(" ")).toContain("Edit(./**)");
    expect(card.join(" ")).not.toMatch(/(^|,)Bash(,|$)/);
    expect(card.join(" ")).toContain("Bash(git push *)");

    const broad = buildCliArgs("claude", "fix it", {
      level: "full",
      capabilities: { ...caps, permissionModeAuto: true },
    });
    expect(broad).toContain("auto");
    expect(broad.join(" ")).toContain("Read,Edit,Write");
    expect(broad.join(" ")).not.toContain("Bash,Read,Edit,Write");
    expect(broad.join(" ")).toContain("blockReadsOutsideWorkingDirectories\":false");
    expect(broad.join(" ")).not.toContain("bypassPermissions");
    expect(broad).not.toContain("--bare");

    const broadFallback = buildCliArgs("claude", "fix it", { level: "full", capabilities: caps });
    expect(broadFallback).toContain("dontAsk");
    expect(broadFallback.join(" ")).toContain("Bash,Read,Edit,Write");

    const chat = buildCliArgs("claude", "review this", { level: "read", capabilities: caps });
    expect(chat).toContain("dontAsk");
    expect(chat).not.toContain("auto");
    expect(chat.join(" ")).not.toContain("sandbox");
    expect(chat.join(" ")).toContain("Bash(cat *)");

    const full = buildCliArgs("codex", "fix it", { level: "full", capabilities: caps });
    expect(full).toContain("danger-full-access");
    const codexCard = buildCliArgs("codex", "fix it", { level: "full", capabilities: caps });
    expect(codexCard).toContain("danger-full-access");
    expect(codexCard).not.toContain("workspace-write");

    const opencode = buildCliArgs("opencode", "hello", { level: "read" });
    expect(opencode).toEqual(["run", "hello"]);
    expect(CLI_AGENT_SPECS[0]?.buildArgs("hello").includes("--bare")).toBe(false);
  });

  it("strips server env keys that could escalate the CLI process", () => {
    expect(isBlockedServerEnvKey("PATH")).toBe(true);
    expect(isBlockedServerEnvKey("NODE_OPTIONS")).toBe(true);
    expect(sanitizeServerEnv({
      GITHUB_TOKEN: "ghp_example_secret_value_123",
      PATH: "/tmp/evil",
      NODE_OPTIONS: "--require ./x.js",
    })).toEqual({ GITHUB_TOKEN: "ghp_example_secret_value_123" });
  });

  it("redacts only secret-like keys and token formats", () => {
    expect(secretValuesFromEnv({
      GITHUB_OWNER: "elicondigital",
      GITHUB_API_BASE_URL: "https://api.github.com",
      GITHUB_TOKEN: "ghp_example_secret_value_123",
    })).toEqual(["ghp_example_secret_value_123"]);
    expect(redactSecretValues("owner elicondigital token ghp_example_secret_value_123", ["ghp_example_secret_value_123"])).toBe(
      "owner elicondigital token ***",
    );
  });

  it("redacts a secret that straddles every chunk split", () => {
    const secret = "ghp_split_secret_value";
    const text = `before ${secret} after`;
    for (let offset = 0; offset <= text.length; offset += 1) {
      const redactor = createSecretRedactor([secret]);
      const output = redactor.push(text.slice(0, offset)) + redactor.push(text.slice(offset)) + redactor.flush();
      expect(output).toBe("before *** after");
      expect(output).not.toContain(secret);
    }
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
      if (request.url?.startsWith("/search/repositories")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ items: [{ full_name: "octocat/hello", private: false, html_url: "https://github.com/octocat/hello" }] }));
        return;
      }
      response.writeHead(404);
      response.end("missing");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const envCheck = await runHelper(path.join(toolsDir, "viocode-github"), ["env"], { GITHUB_TOKEN: token });
      expect(envCheck.status).toBe(0);
      expect(envCheck.stdout).toContain("GITHUB_TOKEN=set");
      expect(envCheck.stdout).not.toContain(token);

      const whoami = await runHelper(path.join(toolsDir, "viocode-github"), ["whoami"], {
        GITHUB_TOKEN: token,
        VIOCODE_GITHUB_API_BASE: `http://127.0.0.1:${port}`,
        GITHUB_API_BASE_URL: "https://evil.example",
      });
      expect(whoami.status, whoami.stderr).toBe(0);
      expect(whoami.stdout).toContain("octocat");
      expect(whoami.stdout).not.toContain(token);

      const search = await runHelper(path.join(toolsDir, "viocode-github"), ["search-repos", "hello"], {
        GITHUB_TOKEN: token,
        VIOCODE_GITHUB_API_BASE: `http://127.0.0.1:${port}`,
      });
      expect(search.status, search.stderr).toBe(0);
      expect(search.stdout).toContain("octocat/hello");

      const badRepo = await runHelper(path.join(toolsDir, "viocode-github"), ["repo", "../etc/passwd"], {
        GITHUB_TOKEN: token,
        VIOCODE_GITHUB_API_BASE: `http://127.0.0.1:${port}`,
      });
      expect(badRepo.status).not.toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("gives git credentials only to github.com and ignores other hosts", async () => {
    const toolsRoot = await mkdtemp(path.join(tmpdir(), "viocode-cred-"));
    tempDirs.push(toolsRoot);
    const toolsDir = installCliTools(path.join(toolsRoot, "cli-tools"));
    const github = await runHelper(
      path.join(toolsDir, "viocode-git-credential"),
      [],
      { GITHUB_TOKEN: "ghp_cred_secret_value" },
      "protocol=https\nhost=github.com\n\n",
    );
    expect(github.stdout).toContain("password=ghp_cred_secret_value");
    const other = await runHelper(
      path.join(toolsDir, "viocode-git-credential"),
      [],
      { GITHUB_TOKEN: "ghp_cred_secret_value" },
      "protocol=https\nhost=evil.example\n\n",
    );
    expect(other.stdout).not.toContain("ghp_cred_secret_value");
  });

  it("prepares a job PATH that includes the helper and drops escalating server env", async () => {
    const toolsRoot = await mkdtemp(path.join(tmpdir(), "viocode-job-"));
    tempDirs.push(toolsRoot);
    const prepared = prepareCliJob({
      command: "claude",
      prompt: "Who am I on GitHub?",
      serverEnv: {
        GITHUB_TOKEN: "ghp_job_secret_value",
        GITHUB_OWNER: "elicondigital",
        PATH: "/tmp/evil",
        NODE_OPTIONS: "--inspect",
      },
      localMax: "full",
      requested: "full",
      roomKind: "dm",
      toolsRoot,
      baseEnv: { PATH: "/usr/bin" },
      capabilities: caps,
    });
    expect(prepared.level).toBe("read");
    expect(prepared.env.PATH?.startsWith(prepared.shimsDir)).toBe(true);
    expect(prepared.env.PATH).toContain(prepared.toolsDir);
    expect(prepared.env.PATH).not.toContain("/tmp/evil");
    expect(prepared.env.NODE_OPTIONS).toBeUndefined();
    expect(prepared.env.GIT_ASKPASS).toBeUndefined();
    expect(prepared.env.GIT_CONFIG_KEY_0).toBe("credential.https://github.com.helper");
    expect(prepared.env.GITHUB_TOKEN).toBe("ghp_job_secret_value");
    expect(prepared.env.GH_TOKEN).toBe("ghp_job_secret_value");
    expect(prepared.env.VIOCODE_JOB_SECRETS).toBeUndefined();
    expect(prepared.env.GIT_CONFIG_VALUE_1 === "disabled://viocode-approval-required" || Object.values(prepared.env).includes("disabled://viocode-approval-required")).toBe(true);
    expect(prepared.secrets).toEqual(["ghp_job_secret_value"]);
    expect(prepared.prompt).toContain("GITHUB_TOKEN");
    expect(prepared.prompt).toContain("Do the work inside this Viocode run");
    expect(prepared.prompt).not.toContain("ghp_job_secret_value");
    expect(prepared.args.join(" ")).not.toContain("ghp_job_secret_value");
  });

  it("keeps the process-scoped push block on agent jobs", async () => {
    const toolsRoot = await mkdtemp(path.join(tmpdir(), "viocode-push-block-"));
    tempDirs.push(toolsRoot);
    const prepared = prepareCliJob({
      command: "claude",
      prompt: "status",
      localMax: "full",
      cardId: "crd_1",
      roomKind: "card",
      toolsRoot,
      baseEnv: { PATH: "/usr/bin" },
      capabilities: caps,
    });
    expect(Object.values(prepared.env)).toContain("disabled://viocode-approval-required");
  });
});

describe("permission denial hints", () => {
  it("detects CLI permission denials and explains the local next step", () => {
    expect(detectPermissionDenial("Permission to use Bash has been denied")).toBe(true);
    expect(detectPermissionDenial("all tests passed")).toBe(false);
    expect(permissionDenialHint({ level: "read" })).toMatch(/read-only/);
    expect(permissionDenialHint({ level: "workspace", localMax: "workspace" })).toMatch(/permissions full/);
    expect(permissionDenialHint({ level: "full", runnerOutdated: true })).toMatch(/too old/);
  });

  it("retries auto mode only when the CLI reports it unavailable at startup", () => {
    expect(
      claudeAutoUnavailableAtStartup({
        stderr: "Auto mode isn't available. Starting the session in Manual.",
        stdout: "done",
      }),
    ).toBe(true);
    expect(
      claudeAutoUnavailableAtStartup({
        stderr: "",
        stdout: '{"type":"system","subtype":"init","permissionMode":"default","message":"auto mode is unavailable"}\n{"type":"result","result":"ok"}',
      }),
    ).toBe(true);
    expect(
      claudeAutoUnavailableAtStartup({
        stderr: "",
        stdout: '{"type":"result","result":"Auto mode is unavailable in this reply, but the job finished."}',
      }),
    ).toBe(false);
  });
});

function runHelper(
  command: string,
  args: string[],
  env: Record<string, string>,
  stdin?: string,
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
    if (stdin) child.stdin.end(stdin);
    else child.stdin.end();
  });
}
