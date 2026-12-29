import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ipIsPrivate, isLoopbackHost } from "./hosted.js";

export type HostLookup = (hostname: string) => Promise<string[]>;

export async function defaultLookup(hostname: string): Promise<string[]> {
  const results = await lookup(hostname, { all: true, verbatim: true });
  return results.map((row) => row.address);
}

export async function assertSafeOutboundUrl(
  raw: string,
  options: { hosted: boolean; lookup?: HostLookup; allowHttp?: boolean } ,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("URL is not valid.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs must not include credentials.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("URL must use http or https.");
  }
  if (options.hosted && parsed.protocol !== "https:" && !options.allowHttp) {
    throw new Error("Hosted mode requires https URLs for outbound integrations.");
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!hostname) throw new Error("URL host is required.");
  if (options.hosted) {
    if (isLoopbackHost(hostname) || hostname.endsWith(".local") || hostname.endsWith(".internal") || hostname === "metadata.google.internal") {
      throw new Error("That host is not allowed.");
    }
    if (isIP(hostname) && ipIsPrivate(hostname)) {
      throw new Error("Private network addresses are not allowed.");
    }
    const lookupHost = options.lookup ?? defaultLookup;
    let addresses: string[] = [];
    try {
      addresses = isIP(hostname) ? [hostname] : await lookupHost(hostname);
    } catch {
      throw new Error("Could not resolve that host.");
    }
    if (addresses.length === 0) throw new Error("Could not resolve that host.");
    for (const address of addresses) {
      if (ipIsPrivate(address) || isLoopbackHost(address)) {
        throw new Error("That host resolves to a private or local address.");
      }
    }
  }
  return parsed;
}

export async function assertSafeOptionalUrl(
  raw: string | null | undefined,
  options: { hosted: boolean; lookup?: HostLookup },
): Promise<void> {
  const trimmed = raw?.trim();
  if (!trimmed) return;
  await assertSafeOutboundUrl(trimmed, options);
}

export function createGuardedFetch(fetchImpl: typeof fetch, options: { hosted: boolean; lookup?: HostLookup }): typeof fetch {
  if (!options.hosted) return fetchImpl;
  const guarded: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    await assertSafeOutboundUrl(url, options);
    return fetchImpl(input, init);
  };
  return guarded;
}
