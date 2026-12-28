import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain } from "electron";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const settingsFile = path.join(app.getPath("userData"), "viocode-desktop.json");

let serverProcess: ChildProcess | null = null;
let mainWindow: BrowserWindow | null = null;

function readSettings(): { controlPlaneUrl: string } {
  try {
    return JSON.parse(readFileSync(settingsFile, "utf8")) as { controlPlaneUrl: string };
  } catch {
    return { controlPlaneUrl: process.env.VIOCODE_CONTROL_PLANE_URL ?? "http://127.0.0.1:8787" };
  }
}

function writeSettings(settings: { controlPlaneUrl: string }): void {
  mkdirSync(path.dirname(settingsFile), { recursive: true });
  writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
}

function isLocalControlPlane(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  } catch {
    return true;
  }
}

async function ensureLocalServer(controlPlaneUrl: string): Promise<void> {
  if (!isLocalControlPlane(controlPlaneUrl)) return;
  try {
    const response = await fetch(`${controlPlaneUrl.replace(/\/$/, "")}/api/health`);
    if (response.ok) return;
  } catch {
    /* start a local server */
  }
  const serverEntry = path.join(repoRoot, "apps/server/dist/index.js");
  if (!existsSync(serverEntry)) return;
  serverProcess = spawn(process.execPath, [serverEntry], {
    cwd: repoRoot,
    env: { ...process.env, VIOCODE_HOST: "127.0.0.1", VIOCODE_PORT: "8787" },
    stdio: "inherit",
  });
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch("http://127.0.0.1:8787/api/health");
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
}

function commandExists(command: string): boolean {
  const pathEnv = process.env.PATH ?? "";
  const suffixes = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of pathEnv.split(path.delimiter)) {
    for (const suffix of suffixes) {
      if (existsSync(path.join(dir, `${command}${suffix}`))) return true;
    }
  }
  return false;
}

function createWindow(): void {
  const settings = readSettings();
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    backgroundColor: "#0e1114",
    webPreferences: {
      preload: path.join(here, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const devUrl = process.env.VIOCODE_WEB_URL;
  if (devUrl) void mainWindow.loadURL(devUrl);
  else void mainWindow.loadURL(settings.controlPlaneUrl);
}

app.whenReady().then(async () => {
  const settings = readSettings();
  await ensureLocalServer(settings.controlPlaneUrl);

  ipcMain.handle("viocode:pick-directory", async () => {
    const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  ipcMain.handle("viocode:detect-clis", async () => [
    { id: "cli-claude", command: "claude", available: commandExists("claude") },
    { id: "cli-codex", command: "codex", available: commandExists("codex") },
    { id: "cli-opencode", command: "opencode", available: commandExists("opencode") },
  ]);
  ipcMain.handle("viocode:get-control-plane", async () => readSettings().controlPlaneUrl);
  ipcMain.handle("viocode:set-control-plane", async (_event, url: string) => {
    writeSettings({ controlPlaneUrl: url });
  });

  createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  serverProcess?.kill("SIGTERM");
});
