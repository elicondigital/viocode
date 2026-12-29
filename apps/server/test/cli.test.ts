import { describe, expect, it } from "vitest";
import { CLI_AGENT_SPECS } from "@viocode/core";
import { createCliAdapter } from "../src/agents/cli.js";

describe("CLI agent adapters", () => {
  it("reports a missing binary instead of spawning a shell", async () => {
    const spec = CLI_AGENT_SPECS[0];
    expect(spec).toBeDefined();
    if (!spec) return;
    const adapter = createCliAdapter(spec, async () => false);
    const events: string[] = [];
    const result = await adapter.run({ prompt: "hello", roomId: "rom_test" }, {
      emit: (event) => {
        if (event.message) events.push(event.message);
      },
    });
    expect(result.status).toBe("failed");
    expect(result.output).toContain("not on PATH");
    expect(events[0]).toContain("claude");
    expect(spec.buildArgs("hello")).toEqual(["-p", "hello"]);
  });

  it("does not suggest @mock when a CLI is missing in a direct message", async () => {
    const spec = CLI_AGENT_SPECS[0];
    expect(spec).toBeDefined();
    if (!spec) return;
    const adapter = createCliAdapter(spec, async () => false);
    const dm = await adapter.run({ prompt: "hello", roomId: "rom_dm", roomKind: "dm" }, { emit: () => undefined });
    expect(dm.output).toContain("Install the CLI.");
    expect(dm.output).not.toContain("@mock");
    const channel = await adapter.run({ prompt: "hello", roomId: "rom_ch", roomKind: "channel" }, { emit: () => undefined });
    expect(channel.output).toContain("@mock");
  });
});
