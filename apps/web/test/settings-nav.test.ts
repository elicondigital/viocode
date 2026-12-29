import { describe, expect, it } from "vitest";
import { parseSettingsHash, settingsHash } from "../src/settings-nav";

describe("settings hash links", () => {
  it("keeps personal, organization, board, and runner deep links", () => {
    expect(parseSettingsHash("#/settings")).toEqual({ area: "personal" });
    expect(parseSettingsHash("#/settings/personal")).toEqual({ area: "personal" });
    expect(parseSettingsHash("#/settings/runners")).toEqual({ area: "personal", runners: true });
    expect(parseSettingsHash("#/settings/organization")).toEqual({ area: "organization" });
    expect(parseSettingsHash("#/settings/board")).toEqual({ area: "board" });
    expect(settingsHash("personal", true)).toBe("#/settings/runners");
  });
});
