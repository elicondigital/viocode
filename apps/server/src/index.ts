import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { createConfiguredApp } from "./app.js";
import { findRepoRoot, loadConfig } from "./config.js";
import { assertHostedSecrets } from "./hosted.js";

const config = loadConfig();
assertHostedSecrets({
  hosted: config.hosted.hosted,
  secretKey: process.env.VIOCODE_SECRET_KEY,
  publicUrl: config.hosted.publicUrl,
});
mkdirSync(config.dataDir, { recursive: true });
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = config.repoRoot ?? findRepoRoot(here);
const viocode = await createConfiguredApp({
  databaseFile: path.join(config.dataDir, "viocode.sqlite"),
  databaseUrl: config.databaseUrl,
  qdrantUrl: config.qdrantUrl,
  repoRoot,
  syncAgents: false,
  materializeWorktrees: config.materializeWorktrees,
  authMode: config.authMode,
  dataDir: config.dataDir,
  hosted: config.hosted.hosted,
  publicUrl: config.hosted.publicUrl,
  allowSignup: config.hosted.allowSignup,
  trustProxy: config.hosted.trustProxy,
});
await viocode.seed();
viocode.startBackgroundSync();

const listener = getRequestListener(viocode.app.fetch);
const server = createServer((request, response) => {
  void listener(request, response);
});
viocode.attachWebSocket(server);
server.listen(config.port, config.host);

console.log(`Viocode listening on http://${config.host}:${config.port}`);
if (config.hosted.hosted) console.log(`Hosted mode: ${config.hosted.publicUrl}`);
if (config.databaseUrl) console.log("Database: Postgres");
else console.log(`Data file: ${path.join(config.dataDir, "viocode.sqlite")}`);
if (config.qdrantUrl) console.log(`Qdrant: ${config.qdrantUrl}`);
