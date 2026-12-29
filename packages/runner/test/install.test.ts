import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = path.resolve(".");
const tempDirs: string[] = [];
const servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  for (const server of servers) await server.close();
  servers.length = 0;
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

async function ensureBundle(): Promise<void> {
  const built = spawnSync(process.execPath, [path.join(repoRoot, "scripts/bundle-runner.mjs")], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (built.status !== 0) {
    throw new Error(built.stderr || built.stdout || "Could not bundle the runner.");
  }
}

async function serveRunnerFiles(): Promise<{ url: string; close: () => Promise<void> }> {
  await ensureBundle();
  const server = createServer((request, response) => {
    const url = request.url ?? "/";
    const send = async (file: string, type: string) => {
      const body = await readFile(file);
      response.writeHead(200, { "content-type": type });
      response.end(body);
    };
    if (url === "/runner/install.sh") {
      void send(path.join(repoRoot, "packages/runner/install/install.sh"), "text/plain");
      return;
    }
    if (url === "/runner/uninstall.sh") {
      void send(path.join(repoRoot, "packages/runner/install/uninstall.sh"), "text/plain");
      return;
    }
    if (url === "/runner/bundle.tgz") {
      void send(path.join(repoRoot, "packages/runner/bundle/bundle.tgz"), "application/gzip");
      return;
    }
    response.writeHead(404);
    response.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const handle = {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
  servers.push(handle);
  return handle;
}

async function makeHome(): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), "viocode-runner-install-"));
  tempDirs.push(home);
  return home;
}

function runScript(
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/sh", [script, ...args], { env });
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

describe("runner install scripts", () => {
  it("installs, reconfigures, and uninstalls without touching the repository", async () => {
    const server = await serveRunnerFiles();
    const home = await makeHome();
    const repo = path.join(home, "project");
    await mkdir(repo, { recursive: true });
    await writeFile(path.join(repo, "README.md"), "keep me\n");
    const env = {
      ...process.env,
      HOME: home,
      XDG_DATA_HOME: path.join(home, ".local/share"),
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_STATE_HOME: path.join(home, ".local/state"),
      VIOCODE_RUNNER_SKIP_SERVICE: "1",
    };

    const install = await runScript(path.join(repoRoot, "packages/runner/install/install.sh"), [
      "--server",
      server.url,
      "--token",
      "first-token",
      "--repo",
      repo,
      "--name",
      "test-laptop",
    ], env);
    expect(install.status, install.stderr).toBe(0);
    expect(install.stdout).not.toContain("first-token");

    const tokenFile = path.join(home, ".config/viocode-runner/token");
    const configFile = path.join(home, ".config/viocode-runner/config.json");
    expect(await readFile(tokenFile, "utf8")).toBe("first-token");
    expect((await stat(tokenFile)).mode & 0o777).toBe(0o600);
    expect((await stat(path.join(home, ".config/viocode-runner"))).mode & 0o777).toBe(0o700);
    const config = JSON.parse(await readFile(configFile, "utf8")) as { server: string; repo: string; name: string };
    expect(config).toEqual({ server: server.url, repo, name: "test-laptop" });
    expect(await readFile(configFile, "utf8")).not.toContain("first-token");

    const runner = path.join(home, ".local/share/viocode-runner/viocode-runner.mjs");
    const runSh = path.join(home, ".local/share/viocode-runner/run.sh");
    expect((await stat(runner)).isFile()).toBe(true);
    const wrapper = await readFile(runSh, "utf8");
    expect(wrapper).toContain(".local/bin");
    expect(wrapper).toContain("/opt/homebrew/bin");
    expect(wrapper).toContain("/usr/local/bin");
    expect(wrapper).not.toContain("first-token");
    expect(wrapper).toContain("sleep 300");

    if (process.platform === "linux") {
      const unit = await readFile(path.join(home, ".config/systemd/user/viocode-runner.service"), "utf8");
      expect(unit).toContain("viocode-runner");
      expect(unit).not.toContain("first-token");
    }

    const detect = spawnSync(process.execPath, [runner, "detect"], { encoding: "utf8", env: { ...env, PATH: "/usr/bin:/bin" } });
    expect(detect.status, detect.stderr).toBe(0);
    expect(detect.stdout).toContain("git:");

    const reinstall = await runScript(path.join(repoRoot, "packages/runner/install/install.sh"), [
      "--server",
      server.url,
      "--token",
      "second-token",
      "--repo",
      repo,
    ], env);
    expect(reinstall.status, reinstall.stderr).toBe(0);
    expect(await readFile(tokenFile, "utf8")).toBe("second-token");

    const uninstall = await runScript(path.join(repoRoot, "packages/runner/install/uninstall.sh"), [], env);
    expect(uninstall.status, uninstall.stderr).toBe(0);
    await expect(stat(path.join(home, ".local/share/viocode-runner"))).rejects.toThrow();
    await expect(stat(path.join(home, ".config/viocode-runner"))).rejects.toThrow();
    expect(await readFile(path.join(repo, "README.md"), "utf8")).toBe("keep me\n");

    const uninstallAgain = await runScript(path.join(repoRoot, "packages/runner/install/uninstall.sh"), [], env);
    expect(uninstallAgain.status, uninstallAgain.stderr).toBe(0);
    expect(await readFile(path.join(repo, "README.md"), "utf8")).toBe("keep me\n");
  });

  it("fails clearly when Node is missing", async () => {
    const home = await makeHome();
    const fakeBin = path.join(home, "fake-bin");
    await mkdir(fakeBin, { recursive: true });
    for (const command of ["curl", "tar", "uname", "mktemp", "mkdir", "chmod", "cp", "rm", "sed", "id"]) {
      const resolved = spawnSync("/bin/sh", ["-c", `command -v ${command}`], { encoding: "utf8" }).stdout.trim();
      if (resolved) {
        await writeFile(path.join(fakeBin, command), `#!/bin/sh\nexec ${resolved} "$@"\n`);
        await chmod(path.join(fakeBin, command), 0o755);
      }
    }
    const result = await runScript(
      path.join(repoRoot, "packages/runner/install/install.sh"),
      ["--server", "http://127.0.0.1:8787"],
      {
        ...process.env,
        HOME: home,
        PATH: fakeBin,
        VIOCODE_RUNNER_SKIP_SERVICE: "1",
      },
    );
    expect(result.status).not.toBe(0);
    expect(`${result.stderr}${result.stdout}`).toMatch(/Node\.js 22 or newer is required/);
    expect(`${result.stderr}${result.stdout}`).toMatch(/nodejs\.org/);
  });

  it("exits with the auth-rejected code when the token is refused", async () => {
    await ensureBundle();
    const { WebSocketServer } = await import("ws");
    const server = createServer();
    const wss = new WebSocketServer({ server, path: "/ws/runner" });
    wss.on("connection", (socket) => {
      socket.close(1008, "Runner token rejected");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const home = await makeHome();
    const configDir = path.join(home, "config");
    await mkdir(configDir, { recursive: true });
    await writeFile(path.join(configDir, "config.json"), JSON.stringify({ server: `http://127.0.0.1:${port}` }));
    await writeFile(path.join(configDir, "token"), "bad-token");
    await chmod(path.join(configDir, "token"), 0o600);

    const child = spawn(process.execPath, [path.join(repoRoot, "packages/runner/bundle/viocode-runner.mjs"), "connect", "--config-dir", configDir], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error("Runner did not exit after token rejection."));
      }, 4000);
      child.on("exit", (exitCode) => {
        clearTimeout(timer);
        resolve(exitCode);
      });
    });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(code).toBe(78);
  });
});
