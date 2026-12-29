import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".map": "application/json",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

export function resolveWebFile(root: string, urlPath: string): string | null {
  let decoded = "/";
  try {
    decoded = decodeURIComponent(urlPath.split("?")[0] ?? "/");
  } catch {
    return null;
  }
  const clean = decoded.replace(/^\/+/, "");
  const relative = clean === "" ? "index.html" : clean;
  const rootPath = normalize(root);
  const full = normalize(join(rootPath, relative));
  if (full !== rootPath && !full.startsWith(rootPath + sep)) return null;
  if (existsSync(full) && statSync(full).isFile()) return full;
  const index = join(rootPath, "index.html");
  return existsSync(index) ? index : null;
}

export async function readWebFile(file: string): Promise<{ body: Buffer; type: string }> {
  const body = await readFile(file);
  return { body, type: TYPES[extname(file)] ?? "application/octet-stream" };
}
