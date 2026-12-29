export interface PageLocation {
  origin: string;
  protocol: string;
  hostname: string;
  host: string;
  port: string;
}

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0:0:0:0:0:0:0:1";
}

function defaultPort(protocol: string): string {
  return protocol === "https:" ? "443" : "80";
}

function effectivePort(port: string, protocol: string): string {
  return port || defaultPort(protocol);
}

/** True when two URLs are the same Viocode server via localhost / 127.0.0.1 / ::1. */
export function isLoopbackAlias(storedUrl: string, location: PageLocation): boolean {
  try {
    const stored = new URL(storedUrl);
    if (stored.protocol !== location.protocol) return false;
    if (effectivePort(stored.port, stored.protocol) !== effectivePort(location.port, location.protocol)) return false;
    return isLoopbackHostname(stored.hostname) && isLoopbackHostname(location.hostname);
  } catch {
    return false;
  }
}

/**
 * Browser API calls must stay on the page origin when the saved control plane
 * is the same local server under another loopback name. localhost and
 * 127.0.0.1 are different cookie hosts, and SameSite=Lax cookies are dropped
 * on that cross-site hop.
 */
export function resolveApiBase(stored: string | null | undefined, location: PageLocation): string {
  const value = stored?.trim();
  if (!value) return "";
  const trimmed = value.replace(/\/$/, "");
  if (trimmed === location.origin) return "";
  if (isLoopbackAlias(trimmed, location)) return "";
  if (trimmed.includes(location.host)) return "";
  return trimmed;
}

export function pageControlPlaneUrl(location: PageLocation = window.location): string {
  return location.origin;
}

/** Local runners on the same machine should dial 127.0.0.1 even when the UI is on localhost. */
export function runnerConnectServer(controlPlaneUrl: string): string {
  const raw = controlPlaneUrl.replace(/\/$/, "") || "http://127.0.0.1:8787";
  try {
    const url = new URL(raw);
    if (isLoopbackHostname(url.hostname)) {
      url.hostname = "127.0.0.1";
      return url.toString().replace(/\/$/, "");
    }
  } catch {
    return raw;
  }
  return raw;
}
