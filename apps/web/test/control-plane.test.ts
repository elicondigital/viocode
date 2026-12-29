import { describe, expect, it } from "vitest";
import { resolveApiBase, runnerConnectServer } from "../src/control-plane";

const localhost = {
  origin: "http://localhost:8787",
  protocol: "http:",
  hostname: "localhost",
  host: "localhost:8787",
  port: "8787",
};

const loopbackIp = {
  origin: "http://127.0.0.1:8787",
  protocol: "http:",
  hostname: "127.0.0.1",
  host: "127.0.0.1:8787",
  port: "8787",
};

describe("control plane URL", () => {
  it("keeps API calls on the page origin when localhost and 127.0.0.1 refer to the same server", () => {
    expect(resolveApiBase("http://127.0.0.1:8787", localhost)).toBe("");
    expect(resolveApiBase("http://localhost:8787", loopbackIp)).toBe("");
    expect(resolveApiBase("http://localhost:8787", localhost)).toBe("");
  });

  it("still allows a genuinely remote control plane", () => {
    expect(resolveApiBase("https://viocode.example:8787", localhost)).toBe("https://viocode.example:8787");
  });

  it("points local runner connect commands at 127.0.0.1", () => {
    expect(runnerConnectServer("http://localhost:8787")).toBe("http://127.0.0.1:8787");
    expect(runnerConnectServer("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
  });
});
