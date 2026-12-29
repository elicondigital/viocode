import { describe, expect, it } from "vitest";
import { createClaudeStreamParser, parseClaudeStreamJson } from "../src/claude-stream.js";
import { buildCliArgs } from "../src/permissions.js";
import { conservativeCliCapabilities } from "../src/cli-caps.js";

const stream = [
  JSON.stringify({ type: "system", subtype: "init" }),
  JSON.stringify({
    type: "assistant",
    message: {
      content: [{ type: "tool_use", name: "Read", input: { file_path: "src/app.ts" } }],
    },
  }),
  JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "text", text: "Done looking." }] },
  }),
  JSON.stringify({ type: "result", subtype: "success", result: "The file looks good." }),
].join("\n");

describe("Claude stream-json parsing", () => {
  it("extracts the final result and tool progress", () => {
    const parser = createClaudeStreamParser();
    const progress = parser.push(`${stream.slice(0, 40)}`);
    expect(progress).toEqual([]);
    const later = parser.push(`${stream.slice(40)}\n`);
    expect(later.some((item) => item.text.includes("Read"))).toBe(true);
    const finished = parser.finish(stream);
    expect(finished.streamed).toBe(true);
    expect(finished.output).toBe("The file looks good.");
  });

  it("leaves plain CLI text unchanged", () => {
    const parsed = parseClaudeStreamJson("Hello from Claude.\n");
    expect(parsed.streamed).toBe(false);
    expect(parsed.output).toBe("Hello from Claude.\n");
  });

  it("adds stream-json flags only when the CLI supports them", () => {
    const plain = buildCliArgs("claude", "review this", { level: "read", capabilities: conservativeCliCapabilities() });
    expect(plain).not.toContain("--output-format");
    const streaming = buildCliArgs("claude", "review this", {
      level: "read",
      capabilities: { ...conservativeCliCapabilities(), streamJson: true, verbose: true },
    });
    expect(streaming).toContain("--output-format");
    expect(streaming).toContain("stream-json");
    expect(streaming).toContain("--verbose");
    expect(streaming).toContain("--permission-mode");
  });
});
