import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RUNNER_VERSION } from "@viocode/core";
import { autoUpdateFromConfig, defaultRunnerConfigDir, loadRunnerConfig } from "./config.js";
import { defaultRunnerDataDir } from "./scratch.js";

export const RUNNER_UPDATE_RESTART_EXIT = 75;

export interface RunnerManifest {
  version: string;
  sha256: string;
  protocolVersion: number;
}

export function installedRunnerPath(argv1 = process.argv[1]): string | null {
  if (!argv1) return null;
  const resolved = path.resolve(argv1);
  return resolved.endsWith(`${path.sep}viocode-runner.mjs`) ? resolved : null;
}

export function installDirFromRunner(runnerPath: string): string {
  return path.dirname(runnerPath);
}

export function compareVersions(left: string, right: string): number {
  const parse = (value: string) =>
    value
      .trim()
      .split(".")
      .map((part) => Number.parseInt(part.replace(/[^0-9].*$/, ""), 10) || 0);
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

export function currentRunnerVersion(installDir?: string | null): string {
  if (installDir) {
    try {
      const stored = readFileSync(path.join(installDir, "VERSION"), "utf8").trim();
      if (stored) return stored;
    } catch {
      // Fall through to the compiled version.
    }
  }
  return RUNNER_VERSION;
}

export async function fetchRunnerManifest(server: string, fetchImpl: typeof fetch = fetch): Promise<RunnerManifest> {
  const origin = server.replace(/\/$/, "").replace(/^ws/, "http");
  const response = await fetchImpl(`${origin}/runner/manifest.json`, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`Could not read the runner manifest (${response.status}).`);
  const parsed = (await response.json()) as Partial<RunnerManifest>;
  if (!parsed.version || !parsed.sha256) throw new Error("The runner manifest is missing a version or checksum.");
  return {
    version: parsed.version,
    sha256: parsed.sha256.toLowerCase(),
    protocolVersion: typeof parsed.protocolVersion === "number" ? parsed.protocolVersion : 0,
  };
}

export async function downloadAndVerifyBundle(options: {
  server: string;
  sha256: string;
  destFile: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const origin = options.server.replace(/\/$/, "").replace(/^ws/, "http");
  const response = await (options.fetchImpl ?? fetch)(`${origin}/runner/bundle.tgz`);
  if (!response.ok) throw new Error(`Could not download the runner bundle (${response.status}).`);
  const body = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha256").update(body).digest("hex");
  if (digest !== options.sha256.toLowerCase()) {
    throw new Error("The downloaded runner bundle did not match the published checksum.");
  }
  writeFileSync(options.destFile, body);
}

export function extractRunnerBundle(archive: string, destDir: string): { runner: string; version: string } {
  mkdirSync(destDir, { recursive: true });
  const listed = spawnSync("tar", ["-tzf", archive], { encoding: "utf8" });
  if (listed.status !== 0) throw new Error("The runner bundle is not a valid archive.");
  const extracted = spawnSync("tar", ["-xzf", archive, "-C", destDir], { encoding: "utf8" });
  if (extracted.status !== 0) throw new Error("Could not extract the runner bundle.");
  const runner = path.join(destDir, "viocode-runner.mjs");
  if (!existsSync(runner)) throw new Error("The runner bundle did not contain viocode-runner.mjs.");
  let version = RUNNER_VERSION;
  try {
    const stored = readFileSync(path.join(destDir, "VERSION"), "utf8").trim();
    if (stored) version = stored;
  } catch {
    // Older bundles may omit VERSION.
  }
  return { runner, version };
}

export function swapRunnerBundle(options: {
  installDir: string;
  nextRunner: string;
  nextVersion: string;
}): void {
  const current = path.join(options.installDir, "viocode-runner.mjs");
  const previous = path.join(options.installDir, "viocode-runner.mjs.prev");
  const staging = path.join(options.installDir, "viocode-runner.mjs.next");
  copyFileSync(options.nextRunner, staging);
  if (existsSync(current)) copyFileSync(current, previous);
  renameSync(staging, current);
  writeFileSync(path.join(options.installDir, "VERSION"), `${options.nextVersion}\n`);
  writeFileSync(path.join(options.installDir, "update-pending"), `${options.nextVersion}\n`);
}

export function rollbackRunnerBundle(installDir: string): boolean {
  const current = path.join(installDir, "viocode-runner.mjs");
  const previous = path.join(installDir, "viocode-runner.mjs.prev");
  if (!existsSync(previous)) return false;
  copyFileSync(previous, current);
  rmSync(path.join(installDir, "update-pending"), { force: true });
  return true;
}

export function clearUpdatePending(installDir: string): void {
  rmSync(path.join(installDir, "update-pending"), { force: true });
}

export function updatePending(installDir: string): boolean {
  return existsSync(path.join(installDir, "update-pending"));
}

export async function applyRunnerUpdate(options: {
  server: string;
  installDir: string;
  fetchImpl?: typeof fetch;
}): Promise<{ updated: boolean; version: string; message: string }> {
  const manifest = await fetchRunnerManifest(options.server, options.fetchImpl);
  const current = currentRunnerVersion(options.installDir);
  if (compareVersions(manifest.version, current) <= 0) {
    return { updated: false, version: current, message: `viocode-runner ${current} is already current.` };
  }
  const temp = mkdtempSync(path.join(tmpdir(), "viocode-runner-update-"));
  try {
    const archive = path.join(temp, "bundle.tgz");
    await downloadAndVerifyBundle({
      server: options.server,
      sha256: manifest.sha256,
      destFile: archive,
      fetchImpl: options.fetchImpl,
    });
    const extracted = extractRunnerBundle(archive, path.join(temp, "extract"));
    swapRunnerBundle({
      installDir: options.installDir,
      nextRunner: extracted.runner,
      nextVersion: extracted.version || manifest.version,
    });
    return {
      updated: true,
      version: extracted.version || manifest.version,
      message: `Updated viocode-runner from ${current} to ${extracted.version || manifest.version}.`,
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function maybeAutoUpdate(options: {
  server: string;
  configDir?: string;
  activeJobs: number;
  log?: (line: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<"idle" | "updated" | "skipped"> {
  const runnerPath = installedRunnerPath();
  if (!runnerPath) return "skipped";
  const configDir = options.configDir ?? defaultRunnerConfigDir();
  const stored = loadRunnerConfig(configDir);
  if (!autoUpdateFromConfig(stored)) return "skipped";
  if (options.activeJobs > 0) return "idle";
  const installDir = installDirFromRunner(runnerPath);
  try {
    const result = await applyRunnerUpdate({
      server: options.server || stored.server || "",
      installDir,
      fetchImpl: options.fetchImpl,
    });
    if (!result.updated) return "skipped";
    options.log?.(result.message);
    return "updated";
  } catch (error) {
    options.log?.(error instanceof Error ? error.message : "Runner update failed.");
    return "skipped";
  }
}

export function defaultInstallDir(): string {
  return defaultRunnerDataDir();
}
