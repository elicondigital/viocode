export type SettingsArea = "personal" | "organization" | "board";

export function isOrgAdminRole(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export function parseSettingsHash(hash: string): { area: SettingsArea; runners?: boolean } | null {
  const value = hash.replace(/^#/, "").replace(/^\//, "");
  if (!value) return null;
  if (value === "settings" || value === "settings/personal") return { area: "personal" };
  if (value === "settings/runners") return { area: "personal", runners: true };
  if (value === "settings/organization") return { area: "organization" };
  if (value === "settings/board" || value === "board-settings") return { area: "board" };
  return null;
}

export function settingsHash(area: SettingsArea, runners = false): string {
  if (area === "organization") return "#/settings/organization";
  if (area === "board") return "#/settings/board";
  return runners ? "#/settings/runners" : "#/settings/personal";
}
