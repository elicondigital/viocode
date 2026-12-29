import { describe, expect, it } from "vitest";
import { deleteBoardConfirmMessage } from "../src/board-actions";

describe("board actions", () => {
  it("explains what delete removes and that the repository stays", () => {
    const message = deleteBoardConfirmMessage("Alpha");
    expect(message).toContain('Delete board "Alpha"');
    expect(message).toContain("cards, rooms, messages");
    expect(message).toContain("code repository");
    expect(message).toContain("not changed");
    expect(message.includes("\u2014")).toBe(false);
    expect(message.includes("\u2013")).toBe(false);
  });
});
