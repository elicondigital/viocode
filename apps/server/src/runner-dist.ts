import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { RUNNER_PROTOCOL_VERSION, RUNNER_VERSION } from "@viocode/core";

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

export function runnerBundleManifest(repoRoot: string): {
  version: string;
  sha256: string;
  mjsSha256: string;
  protocolVersion: number;
} | null {
  const archive = ensureRunnerBundle(repoRoot);
  if (!archive) return null;
  const body = readFileSync(archive);
  let version = RUNNER_VERSION;
  const versionFile = path.join(runnerBundleDir(repoRoot), "VERSION");
  if (existsSync(versionFile)) {
    const stored = readFileSync(versionFile, "utf8").trim();
    if (stored) version = stored;
  }
  const runnerFile = path.join(runnerBundleDir(repoRoot), "viocode-runner.mjs");
  if (!existsSync(runnerFile)) return null;
  return {
    version,
    sha256: createHash("sha256").update(body).digest("hex"),
    mjsSha256: createHash("sha256").update(readFileSync(runnerFile)).digest("hex"),
    protocolVersion: RUNNER_PROTOCOL_VERSION,
  };
}
