import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export function runnerInstallDir(repoRoot: string): string {
  return path.join(repoRoot, "packages", "runner", "install");
}

export function runnerBundleDir(repoRoot: string): string {
  return path.join(repoRoot, "packages", "runner", "bundle");
}

export function requestOrigin(requestUrl: string, headers: { proto?: string; host?: string; forwardedHost?: string }): string {
  const url = new URL(requestUrl, "http://127.0.0.1");
  const proto = headers.proto?.split(",")[0]?.trim() || url.protocol.replace(":", "") || "http";
  const host = headers.forwardedHost?.split(",")[0]?.trim() || headers.host?.trim() || url.host;
  return `${proto}://${host}`;
}

export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function renderInstallScript(source: string, serverUrl: string): string {
  return source.replace('DEFAULT_SERVER=""', `DEFAULT_SERVER=${shellSingleQuote(serverUrl)}`);
}

export function readRunnerInstallFile(repoRoot: string, name: "install.sh" | "uninstall.sh"): string | null {
  const file = path.join(runnerInstallDir(repoRoot), name);
  if (!existsSync(file)) return null;
  return readFileSync(file, "utf8");
}

export function ensureRunnerBundle(repoRoot: string): string | null {
  const archive = path.join(runnerBundleDir(repoRoot), "bundle.tgz");
  if (existsSync(archive)) return archive;
  const script = path.join(repoRoot, "scripts", "bundle-runner.mjs");
  if (!existsSync(script)) return null;
  const built = spawnSync(process.execPath, [script], {
    cwd: repoRoot,
    stdio: "ignore",
  });
  if (built.status === 0 && existsSync(archive)) return archive;
  return existsSync(archive) ? archive : null;
}
