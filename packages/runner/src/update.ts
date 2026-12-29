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
export const RUNNER_UPDATE_INTERVAL_MS = 30 * 60 * 1000;

export interface RunnerManifest {
  version: string;
  sha256: string;
  mjsSha256: string;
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

export function hashFile(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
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

export function currentRunnerHash(installDir: string): string | null {
  const file = path.join(installDir, "viocode-runner.mjs");
  if (!existsSync(file)) return null;
  return hashFile(file);
}

export function rejectedBuildHash(installDir: string): string | null {
  try {
    const stored = readFileSync(path.join(installDir, "update-rejected"), "utf8").trim().toLowerCase();
    return stored || null;
  } catch {
    return null;
  }
}

export function rememberRejectedBuild(installDir: string, hash: string): void {
  writeFileSync(path.join(installDir, "update-rejected"), `${hash.toLowerCase()}\n`);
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
    mjsSha256: (parsed.mjsSha256 ?? "").toLowerCase(),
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

export function extractRunnerBundle(archive: string, destDir: string): { runner: string; version: string; hash: string } {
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
  return { runner, version, hash: hashFile(runner) };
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
  if (existsSync(current)) rememberRejectedBuild(installDir, hashFile(current));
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
  activeJobs?: () => number;
  allowRejected?: boolean;
}): Promise<{ updated: boolean; version: string; hash: string | null; message: string }> {
  const manifest = await fetchRunnerManifest(options.server, options.fetchImpl);
  const currentHash = currentRunnerHash(options.installDir);
  const currentVersion = currentRunnerVersion(options.installDir);
  if (manifest.mjsSha256 && currentHash === manifest.mjsSha256) {
    return {
      updated: false,
      version: currentVersion,
      hash: currentHash,
      message: `viocode-runner ${currentVersion} is already current.`,
    };
  }
  if (!options.allowRejected && manifest.mjsSha256 && rejectedBuildHash(options.installDir) === manifest.mjsSha256) {
    return {
      updated: false,
      version: currentVersion,
      hash: currentHash,
      message: "Skipping a runner build that failed to start after the last update.",
    };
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
    if (manifest.mjsSha256 && extracted.hash !== manifest.mjsSha256) {
      throw new Error("The extracted runner bundle did not match the published runner hash.");
    }
    if (currentHash && extracted.hash === currentHash) {
      return {
        updated: false,
        version: currentVersion,
        hash: currentHash,
        message: `viocode-runner ${currentVersion} is already current.`,
      };
    }
    if (!options.allowRejected && rejectedBuildHash(options.installDir) === extracted.hash) {
      return {
        updated: false,
        version: currentVersion,
        hash: currentHash,
        message: "Skipping a runner build that failed to start after the last update.",
      };
    }
    if ((options.activeJobs?.() ?? 0) > 0) {
      return {
        updated: false,
        version: currentVersion,
        hash: currentHash,
        message: "A job started while the update was downloading. The runner will retry when idle.",
      };
    }
    swapRunnerBundle({
      installDir: options.installDir,
      nextRunner: extracted.runner,
      nextVersion: extracted.version || manifest.version,
    });
    return {
      updated: true,
      version: extracted.version || manifest.version,
      hash: extracted.hash,
      message: `Updated viocode-runner from ${currentVersion} to ${extracted.version || manifest.version}.`,
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function maybeAutoUpdate(options: {
  server: string;
  configDir?: string;
  activeJobs: number | (() => number);
  log?: (line: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<"idle" | "updated" | "skipped"> {
  const runnerPath = installedRunnerPath();
  if (!runnerPath) return "skipped";
  const configDir = options.configDir ?? defaultRunnerConfigDir();
  const stored = loadRunnerConfig(configDir);
  if (!autoUpdateFromConfig(stored)) return "skipped";
  const jobs = typeof options.activeJobs === "function" ? options.activeJobs() : options.activeJobs;
  if (jobs > 0) return "idle";
  const installDir = installDirFromRunner(runnerPath);
  try {
    const result = await applyRunnerUpdate({
      server: options.server || stored.server || "",
      installDir,
      fetchImpl: options.fetchImpl,
      activeJobs: typeof options.activeJobs === "function" ? options.activeJobs : () => options.activeJobs as number,
    });
    if (!result.updated) {
      if (result.message.includes("job started")) return "idle";
      return "skipped";
    }
    const remaining = typeof options.activeJobs === "function" ? options.activeJobs() : options.activeJobs;
    if (remaining > 0) {
      rollbackRunnerBundle(installDir);
      rmSync(path.join(installDir, "update-rejected"), { force: true });
      return "idle";
    }
    options.log?.(result.message);
    return "updated";
  } catch (error) {
    options.log?.(error instanceof Error ? error.message : "Runner update failed.");
    return "skipped";
  }
}

export function restartInstalledRunnerService(): boolean {
  if (process.env.VIOCODE_RUNNER_SKIP_SERVICE === "1") return false;
  if (process.platform === "darwin") {
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    if (uid == null) return false;
    const kicked = spawnSync("launchctl", ["kickstart", "-k", `gui/${uid}/io.viocode.runner`], { encoding: "utf8" });
    return kicked.status === 0;
  }
  const restarted = spawnSync("systemctl", ["--user", "restart", "viocode-runner.service"], { encoding: "utf8" });
  return restarted.status === 0;
}

export function defaultInstallDir(): string {
  return defaultRunnerDataDir();
}
