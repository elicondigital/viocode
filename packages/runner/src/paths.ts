import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export function extraToolDirs(home = homedir(), platform = process.platform): string[] {
  const dirs = [
    path.join(home, ".local", "bin"),
    path.join(home, "bin"),
    path.join(home, ".opencode", "bin"),
    path.join(home, ".bun", "bin"),
    path.join(home, ".cargo", "bin"),
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".volta", "bin"),
    path.join(home, ".asdf", "shims"),
    path.join(home, "n", "bin"),
    path.join(home, ".local", "share", "mise", "shims"),
    path.join(home, ".local", "share", "fnm", "aliases", "default", "bin"),
    path.join(home, ".local", "share", "pnpm"),
    path.join(home, "Library", "pnpm"),
  ];
  const nvmRoot = path.join(home, ".nvm", "versions", "node");
  if (existsSync(nvmRoot)) {
    try {
      const versions = readdirSync(nvmRoot)
        .filter((name) => name.startsWith("v"))
        .sort()
        .reverse();
      for (const version of versions) dirs.push(path.join(nvmRoot, version, "bin"));
    } catch {
      // Ignore unreadable nvm installs and keep the rest of PATH.
    }
  }
  dirs.push("/opt/homebrew/bin", "/opt/homebrew/sbin", "/home/linuxbrew/.linuxbrew/bin", "/usr/local/bin");
  dirs.push("/usr/bin", "/bin", "/usr/sbin", "/sbin");
  void platform;
  return dirs.filter((dir) => existsSync(dir));
}

export function mergePath(current: string, extras: string[], delimiter = path.delimiter): string {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const part of [...current.split(delimiter), ...extras]) {
    if (!part || seen.has(part)) continue;
    seen.add(part);
    merged.push(part);
  }
  return merged.join(delimiter);
}

export function applyUserToolPath(home = homedir()): string {
  const next = mergePath(process.env.PATH ?? "", extraToolDirs(home));
  process.env.PATH = next;
  return next;
}
