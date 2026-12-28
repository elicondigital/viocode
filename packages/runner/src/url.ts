export function runnerSocketUrl(server: string): string {
  const trimmed = server.trim();
  if (!trimmed) throw new Error("Server URL is required.");
  const withProtocol = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const parsed = new URL(withProtocol);
  if (parsed.protocol === "http:") parsed.protocol = "ws:";
  else if (parsed.protocol === "https:") parsed.protocol = "wss:";
  else if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error("Server URL must be http(s) or ws(s).");
  }
  parsed.pathname = "/ws/runner";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}
