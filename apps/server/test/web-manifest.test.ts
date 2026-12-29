import { mkdtemp, mkdir, writeFile, copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, type ViocodeApp } from "../src/app.js";
import { loadSecretBox } from "../src/crypto.js";

const repoRoot = path.resolve(".");
const publicRoot = path.join(repoRoot, "apps", "web", "public");
const apps: ViocodeApp[] = [];
const tempDirs: string[] = [];

const ASSETS = [
  { path: "/manifest.webmanifest", type: "application/manifest+json", file: "manifest.webmanifest" },
  { path: "/icons/icon-192.png", type: "image/png", file: "icons/icon-192.png" },
  { path: "/icons/icon-512.png", type: "image/png", file: "icons/icon-512.png" },
  { path: "/icons/icon-maskable-512.png", type: "image/png", file: "icons/icon-maskable-512.png" },
  { path: "/apple-touch-icon.png", type: "image/png", file: "apple-touch-icon.png" },
] as const;

afterEach(async () => {
  for (const created of apps) created.close();
  apps.length = 0;
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

async function webRootWithPublicAssets(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "viocode-web-"));
  tempDirs.push(dir);
  await writeFile(path.join(dir, "index.html"), "<!doctype html><title>Viocode</title><div id=\"root\"></div>");
  await mkdir(path.join(dir, "icons"), { recursive: true });
  for (const asset of ASSETS) {
    await copyFile(path.join(publicRoot, asset.file), path.join(dir, asset.file));
  }
  return dir;
}

function selfHostedApp(webRoot: string): ViocodeApp {
  const created = createApp({
    repoRoot,
    syncAgents: true,
    streamDelayMs: 0,
    webRoot,
    materializeWorktrees: false,
    authMode: "required",
  });
  apps.push(created);
  return created;
}

function hostedApp(webRoot: string): ViocodeApp {
  const created = createApp({
    repoRoot,
    syncAgents: true,
    streamDelayMs: 0,
    webRoot,
    materializeWorktrees: false,
    authMode: "required",
    hosted: true,
    publicUrl: "https://app.viocode.dev",
    secretBox: loadSecretBox({ VIOCODE_SECRET_KEY: "hosted-test-secret-key-32chars" }),
  });
  apps.push(created);
  return created;
}

async function expectInstallAssets(api: ViocodeApp["app"]): Promise<void> {
  const manifestResponse = await api.request("http://localhost:8787/manifest.webmanifest");
  expect(manifestResponse.status).toBe(200);
  expect(manifestResponse.headers.get("content-type")).toBe("application/manifest+json");
  const manifest = (await manifestResponse.json()) as {
    name?: string;
    display?: string;
    start_url?: string;
    scope?: string;
    theme_color?: string;
    background_color?: string;
    icons?: Array<{ src?: string; sizes?: string; purpose?: string }>;
  };
  expect(manifest.name).toBe("Viocode");
  expect(manifest.display).toBe("standalone");
  expect(manifest.start_url).toBe("/");
  expect(manifest.scope).toBe("/");
  expect(manifest.theme_color).toBe("#0e1114");
  expect(manifest.background_color).toBe("#0e1114");
  expect(manifest.icons?.some((icon) => icon.sizes === "192x192")).toBe(true);
  expect(manifest.icons?.some((icon) => icon.sizes === "512x512")).toBe(true);
  expect(manifest.icons?.some((icon) => icon.purpose === "maskable")).toBe(true);

  for (const asset of ASSETS) {
    const response = await api.request(`http://localhost:8787${asset.path}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(asset.type);
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.subarray(0, 15).toString("utf8").toLowerCase()).not.toContain("<!doctype html");
    if (asset.type === "image/png") {
      expect(body.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }
  }

  const spa = await api.request("http://localhost:8787/rooms/example");
  expect(spa.status).toBe(200);
  expect(spa.headers.get("content-type")).toBe("text/html; charset=utf-8");
}

describe("installable web app assets", () => {
  it("serves the manifest and icons without authentication in self-hosted mode", async () => {
    const { app } = selfHostedApp(await webRootWithPublicAssets());
    const denied = await app.request("http://localhost:8787/api/projects");
    expect(denied.status).toBe(401);
    await expectInstallAssets(app);
  });

  it("serves the manifest and icons without authentication in hosted mode", async () => {
    const { app } = hostedApp(await webRootWithPublicAssets());
    const denied = await app.request("http://localhost:8787/api/projects");
    expect(denied.status).toBe(401);
    await expectInstallAssets(app);
  });
});
