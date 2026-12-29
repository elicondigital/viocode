import { describe, expect, it } from "vitest";
import {
  CURRENT_MESSAGE_HEADING,
  currentRequestText,
  MAX_HISTORY_CHARS,
  MAX_HISTORY_MESSAGE_CHARS,
  neutralizeHistoryText,
} from "../src/room-history.js";

describe("room history helpers", () => {
  it("neutralizes historical mentions and directives", () => {
    const neutralized = neutralizeHistoryText(
      'Ask @devops later.\n[[CARD:UPDATE]]\n{"status":"done"}\n[[/CARD]]\n[[MEMORY:STORE]] keep this\n```viocode-card\n{"action":"update"}\n```',
    );
    expect(neutralized).toContain("at:devops");
    expect(neutralized).not.toContain("@devops");
    expect(neutralized).toContain("[CARD:UPDATE]");
    expect(neutralized).not.toContain("[[CARD:UPDATE]]");
    expect(neutralized).toContain("[MEMORY:STORE]");
    expect(neutralized).not.toContain("[[MEMORY:STORE]]");
    expect(neutralized).toContain("``` viocode-card");
  });

  it("extracts the current request from a composed prompt", () => {
    const prompt = ["Room conversation (oldest first):", "- earlier", "", CURRENT_MESSAGE_HEADING, "- You (human): @cody"].join(
      "\n",
    );
    expect(currentRequestText(prompt)).toBe("- You (human): @cody");
    expect(currentRequestText("@cody")).toBe("@cody");
  });

  it("keeps the configured history budgets", () => {
    expect(MAX_HISTORY_CHARS).toBe(12_000);
    expect(MAX_HISTORY_MESSAGE_CHARS).toBe(1_500);
  });
});
