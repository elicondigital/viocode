import { describe, expect, it } from "vitest";
import { isDirectRun, parseArgs } from "../src/cli.js";
import { RUNNER_AUTH_REJECTED_MESSAGE, startRunnerConnection } from "../src/connect.js";
import { formatDetection } from "../src/detect.js";
import { runnerSocketUrl } from "../src/url.js";

describe("runner CLI helpers", () => {
  it("parses connect flags", () => {
    expect(
      parseArgs([
        "connect",
        "--server",
        "https://viocode.example",
        "--token",
        "abc",
        "--repo",
        "/tmp/repo",
        "--name",
        "laptop",
      ]),
    ).toEqual({
      command: "connect",
      help: false,
      server: "https://viocode.example",
      token: "abc",
      repo: "/tmp/repo",
      name: "laptop",
      configDir: undefined,
      allow: [],
    });
  });

  it("parses --config-dir", () => {
    expect(parseArgs(["connect", "--config-dir", "/tmp/viocode-runner"])).toEqual({
      command: "connect",
      help: false,
      configDir: "/tmp/viocode-runner",
      allow: [],
    });
  });

  it("parses the permissions command", () => {
    expect(parseArgs(["permissions"])).toEqual({
      command: "permissions",
      help: false,
      allow: [],
    });
    expect(parseArgs(["permissions", "read", "--config-dir", "/tmp/viocode-runner"])).toEqual({
      command: "permissions",
      help: false,
      level: "read",
      configDir: "/tmp/viocode-runner",
      allow: [],
    });
  });

  it("parses the block command", () => {
    expect(parseArgs(["block"])).toEqual({
      command: "block",
      help: false,
      allow: [],
    });
    expect(parseArgs(["block", "add", "zellij", "--config-dir", "/tmp/viocode-runner"])).toEqual({
      command: "block",
      help: false,
      blockAction: "add",
      blockCommand: "zellij",
      configDir: "/tmp/viocode-runner",
      allow: [],
    });
  });

  it("parses the update command", () => {
    expect(parseArgs(["update", "--disable", "--config-dir", "/tmp/viocode-runner"])).toEqual({
      command: "update",
      help: false,
      disable: true,
      configDir: "/tmp/viocode-runner",
      allow: [],
    });
  });

  it("treats the bundled runner filename as a direct CLI entry", () => {
    expect(isDirectRun("file:///tmp/viocode-runner.mjs", "/tmp/viocode-runner.mjs")).toBe(true);
    expect(isDirectRun("file:///repo/packages/runner/src/cli.ts", "/repo/packages/runner/src/cli.ts")).toBe(true);
    expect(isDirectRun("file:///repo/packages/runner/src/cli.ts", "/usr/bin/vitest")).toBe(false);
  });

  it("converts http and ws server URLs to the runner socket", () => {
    expect(runnerSocketUrl("http://127.0.0.1:8787")).toBe("ws://127.0.0.1:8787/ws/runner");
    expect(runnerSocketUrl("https://viocode.elicon.io")).toBe("wss://viocode.elicon.io/ws/runner");
    expect(runnerSocketUrl("wss://control.example/ignored")).toBe("wss://control.example/ws/runner");
  });

  it("formats detected CLIs", () => {
    expect(formatDetection({ claude: true, codex: false, opencode: true, git: true })).toContain("claude: yes");
    expect(formatDetection({ claude: true, codex: false, opencode: true, git: true })).toContain("codex: no");
  });

  it("schedules a reconnect when the control plane is down", async () => {
    const logs: string[] = [];
    const connection = startRunnerConnection({
      server: "http://127.0.0.1:1",
      reconnect: true,
      log: (line) => logs.push(line),
    });
    const started = Date.now();
    while (Date.now() - started < 2500 && !logs.some((line) => line.includes("Reconnecting"))) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    connection.close();
    expect(logs.some((line) => line.includes("Reconnecting"))).toBe(true);
  });

  it("does not reconnect after a runner token rejection", async () => {
    const { createServer } = await import("node:http");
    const { WebSocketServer } = await import("ws");
    const server = createServer();
    const wss = new WebSocketServer({ server, path: "/ws/runner" });
    wss.on("connection", (socket) => {
      socket.close(1008, "Runner token rejected");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const logs: string[] = [];
    let rejected = false;
    const connection = startRunnerConnection({
      server: `http://127.0.0.1:${port}`,
      token: "bad-token",
      reconnect: true,
      log: (line) => logs.push(line),
      onAuthRejected: () => {
        rejected = true;
      },
    });
    const started = Date.now();
    while (Date.now() - started < 2500 && !rejected) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    connection.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(rejected).toBe(true);
    expect(logs.some((line) => line.includes(RUNNER_AUTH_REJECTED_MESSAGE))).toBe(true);
    expect(logs.some((line) => line.includes("Reconnecting"))).toBe(false);
  });
});
