import { describe, expect, it } from "vitest";
import { parseMentions, routeAgentMentions } from "../src/mentions.js";

describe("parseMentions", () => {
  it("routes known agent aliases and leaves people as human mentions", () => {
    const mentions = parseMentions("Ask @Claude and @mock, then ping @sam.");
    expect(mentions.map((mention) => [mention.handle, mention.kind, mention.adapterId])).toEqual([
      ["claude", "agent", "claude-code"],
      ["mock", "agent", "mock"],
      ["sam", "human", null],
    ]);
  });

  it("does not treat email addresses as mentions", () => {
    expect(parseMentions("mail ada@viocode.dev about @opencode.")).toEqual([
      expect.objectContaining({ handle: "opencode", adapterId: "opencode", kind: "agent" }),
    ]);
  });

  it("reads a mention after punctuation", () => {
    expect(parseMentions("(@codex) take this")).toEqual([
      expect.objectContaining({ handle: "codex", adapterId: "codex" }),
    ]);
  });

  it("maps @agent to the default adapter and dedupes routed runs", () => {
    expect(routeAgentMentions("@agent @mock @agent")).toEqual(["mock"]);
    expect(routeAgentMentions("@agent", { defaultAdapterId: "codex" })).toEqual(["codex"]);
  });

  it("recognizes the claude-code handle", () => {
    expect(routeAgentMentions("please @claude-code")).toEqual(["claude-code"]);
  });
});
