import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli.js";
import { startRunnerConnection } from "../src/connect.js";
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
    });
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
});
