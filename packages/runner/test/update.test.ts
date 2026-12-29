import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { applyRunnerUpdate, hashFile, rejectedBuildHash, rollbackRunnerBundle, swapRunnerBundle } from "../src/update.js";

const tempDirs: string[] = [];
const servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  for (const server of servers) await server.close();
  servers.length = 0;
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

describe("runner updates", () => {
  it("updates when the runner hash differs even if the version string is unchanged", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "viocode-runner-hash-"));
    tempDirs.push(root);
    const installDir = path.join(root, "install");
    const packDir = path.join(root, "pack");
    await mkdir(installDir, { recursive: true });
    await mkdir(packDir, { recursive: true });
    await writeFile(path.join(installDir, "viocode-runner.mjs"), "old-runner\n");
    await writeFile(path.join(installDir, "VERSION"), "0.4.0\n");
    await writeFile(path.join(packDir, "viocode-runner.mjs"), "new-runner\n");
    await writeFile(path.join(packDir, "VERSION"), "0.4.0\n");
    const archive = path.join(root, "bundle.tgz");
    expect(spawnSync("tar", ["-czf", archive, "-C", packDir, "viocode-runner.mjs", "VERSION"]).status).toBe(0);
    const body = await readFile(archive);
    const sha256 = createHash("sha256").update(body).digest("hex");
    const mjsSha256 = hashFile(path.join(packDir, "viocode-runner.mjs"));
    const server = createServer((request, response) => {
      if (request.url === "/runner/manifest.json") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ version: "0.4.0", sha256, mjsSha256, protocolVersion: 5 }));
        return;
      }
      response.writeHead(200, { "content-type": "application/gzip" });
      response.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    servers.push({
      close: () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    });
    const result = await applyRunnerUpdate({ server: `http://127.0.0.1:${port}`, installDir });
    expect(result.updated).toBe(true);
    expect(await readFile(path.join(installDir, "viocode-runner.mjs"), "utf8")).toBe("new-runner\n");
  });

  it("downloads, verifies, swaps, and can roll back a bundle", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "viocode-runner-update-"));
    tempDirs.push(root);
    const installDir = path.join(root, "install");
    const packDir = path.join(root, "pack");
    await mkdir(installDir, { recursive: true });
    await mkdir(packDir, { recursive: true });
    await writeFile(path.join(installDir, "viocode-runner.mjs"), "old-runner\n");
    await writeFile(path.join(installDir, "VERSION"), "0.3.0\n");
    await writeFile(path.join(packDir, "viocode-runner.mjs"), "new-runner\n");
    await writeFile(path.join(packDir, "VERSION"), "0.4.0\n");
    const archive = path.join(root, "bundle.tgz");
    const packed = spawnSync("tar", ["-czf", archive, "-C", packDir, "viocode-runner.mjs", "VERSION"]);
    expect(packed.status).toBe(0);
    const body = await readFile(archive);
    const sha256 = createHash("sha256").update(body).digest("hex");

    const server = createServer((request, response) => {
      if (request.url === "/runner/manifest.json") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ version: "0.4.0", sha256, mjsSha256: createHash("sha256").update("new-runner\n").digest("hex"), protocolVersion: 5 }));
        return;
      }
      if (request.url === "/runner/bundle.tgz") {
        response.writeHead(200, { "content-type": "application/gzip" });
        response.end(body);
        return;
      }
      response.writeHead(404);
      response.end("missing");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    servers.push({
      close: () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    });

    const result = await applyRunnerUpdate({ server: `http://127.0.0.1:${port}`, installDir });
    expect(result.updated).toBe(true);
    expect(await readFile(path.join(installDir, "viocode-runner.mjs"), "utf8")).toBe("new-runner\n");
    expect(await readFile(path.join(installDir, "VERSION"), "utf8")).toBe("0.4.0\n");
    expect(await readFile(path.join(installDir, "viocode-runner.mjs.prev"), "utf8")).toBe("old-runner\n");
    expect(rollbackRunnerBundle(installDir)).toBe(true);
    expect(await readFile(path.join(installDir, "viocode-runner.mjs"), "utf8")).toBe("old-runner\n");
    expect(rejectedBuildHash(installDir)).toBe(createHash("sha256").update("new-runner\n").digest("hex"));
  });

  it("does not swap while a job is running", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "viocode-runner-busy-"));
    tempDirs.push(root);
    const installDir = path.join(root, "install");
    const packDir = path.join(root, "pack");
    await mkdir(installDir, { recursive: true });
    await mkdir(packDir, { recursive: true });
    await writeFile(path.join(installDir, "viocode-runner.mjs"), "old-runner\n");
    await writeFile(path.join(packDir, "viocode-runner.mjs"), "new-runner\n");
    const archive = path.join(root, "bundle.tgz");
    expect(spawnSync("tar", ["-czf", archive, "-C", packDir, "viocode-runner.mjs"]).status).toBe(0);
    const body = await readFile(archive);
    const sha256 = createHash("sha256").update(body).digest("hex");
    const mjsSha256 = hashFile(path.join(packDir, "viocode-runner.mjs"));
    const server = createServer((request, response) => {
      if (request.url === "/runner/manifest.json") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ version: "0.4.0", sha256, mjsSha256, protocolVersion: 5 }));
        return;
      }
      response.writeHead(200);
      response.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    servers.push({
      close: () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    });
    const result = await applyRunnerUpdate({
      server: `http://127.0.0.1:${port}`,
      installDir,
      activeJobs: () => 1,
    });
    expect(result.updated).toBe(false);
    expect(await readFile(path.join(installDir, "viocode-runner.mjs"), "utf8")).toBe("old-runner\n");
  });

  it("rejects a bundle whose checksum does not match", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "viocode-runner-bad-"));
    tempDirs.push(root);
    const installDir = path.join(root, "install");
    await mkdir(installDir, { recursive: true });
    await writeFile(path.join(installDir, "viocode-runner.mjs"), "old-runner\n");
    await writeFile(path.join(installDir, "VERSION"), "0.3.0\n");
    const server = createServer((request, response) => {
      if (request.url === "/runner/manifest.json") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ version: "0.4.0", sha256: "00".repeat(32), protocolVersion: 5 }));
        return;
      }
      response.writeHead(200, { "content-type": "application/gzip" });
      response.end("not-the-bundle");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    servers.push({
      close: () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    });
    await expect(applyRunnerUpdate({ server: `http://127.0.0.1:${port}`, installDir })).rejects.toThrow(/checksum/);
    expect(await readFile(path.join(installDir, "viocode-runner.mjs"), "utf8")).toBe("old-runner\n");
  });

  it("keeps the previous bundle when swap is asked to roll back without a download", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "viocode-runner-swap-"));
    tempDirs.push(root);
    await writeFile(path.join(root, "viocode-runner.mjs"), "old\n");
    await writeFile(path.join(root, "next.mjs"), "new\n");
    swapRunnerBundle({ installDir: root, nextRunner: path.join(root, "next.mjs"), nextVersion: "0.4.0" });
    expect(await readFile(path.join(root, "viocode-runner.mjs"), "utf8")).toBe("new\n");
  });
});
