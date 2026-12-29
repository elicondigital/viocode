import { spawnSync } from "node:child_process";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, type ViocodeApp } from "../src/app.js";
import { renderInstallScript, requestOrigin, shellSingleQuote } from "../src/runner-dist.js";

const repoRoot = path.resolve(".");
const apps: ViocodeApp[] = [];

function app(authMode: "local" | "required" = "local"): ViocodeApp {
  const created = createApp({
    repoRoot,
    syncAgents: false,
    streamDelayMs: 0,
    webRoot: null,
    authMode,
  });
  apps.push(created);
  return created;
}

afterEach(() => {
  for (const created of apps) created.close();
  apps.length = 0;
});

describe("runner download endpoints", () => {
  it("serves the installer, uninstaller, and bundle without authentication", async () => {
    spawnSync(process.execPath, [path.join(repoRoot, "scripts/bundle-runner.mjs")], { cwd: repoRoot, stdio: "ignore" });
    const created = app("required");
    const install = await created.app.request("http://localhost:8787/runner/install.sh");
    const uninstall = await created.app.request("http://localhost:8787/runner/uninstall.sh");
    const bundle = await created.app.request("http://localhost:8787/runner/bundle.tgz");
    const manifest = await created.app.request("http://localhost:8787/runner/manifest.json");
    expect(install.status).toBe(200);
    expect(uninstall.status).toBe(200);
    expect(bundle.status).toBe(200);
    expect(manifest.status).toBe(200);
    const manifestBody = (await manifest.json()) as { version?: string; sha256?: string; mjsSha256?: string };
    expect(manifestBody.version).toBe("0.4.0");
    expect(manifestBody.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifestBody.mjsSha256).toMatch(/^[a-f0-9]{64}$/);
    const installBody = await install.text();
    const uninstallBody = await uninstall.text();
    expect(installBody).toContain("DEFAULT_SERVER='http://localhost:8787'");
    expect(installBody).toContain("Node.js 22");
    expect(uninstallBody).toContain("Repositories and worktrees were left in place.");
    expect(installBody).not.toMatch(/Bearer [A-Za-z0-9]/);
    expect(install.headers.get("content-type")).toContain("text/plain");
    expect((await bundle.arrayBuffer()).byteLength).toBeGreaterThan(100);
  });

  it("does not treat runner downloads as the web app shell", async () => {
    const created = app("required");
    const missing = await created.app.request("http://localhost:8787/runner/missing");
    expect(missing.status).toBe(404);
  });

  it("quotes shell values and request origins", () => {
    expect(shellSingleQuote("it's")).toBe(`'it'\\''s'`);
    expect(requestOrigin("http://127.0.0.1:8787/runner/install.sh", { host: "localhost:8787" })).toBe("http://localhost:8787");
    expect(renderInstallScript('DEFAULT_SERVER=""\n', "http://localhost:8787")).toContain("DEFAULT_SERVER='http://localhost:8787'");
  });
});
