import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "./app.js";
import { findRepoRoot, loadConfig } from "./config.js";

const config = loadConfig();
mkdirSync(config.dataDir, { recursive: true });
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = config.repoRoot ?? findRepoRoot(here);
const viocode = createApp({
  databaseFile: path.join(config.dataDir, "viocode.sqlite"),
  repoRoot,
  syncAgents: false,
});
viocode.seed();

const listener = getRequestListener(viocode.app.fetch);
const server = createServer((request, response) => {
  void listener(request, response);
});
viocode.attachWebSocket(server);
server.listen(config.port, config.host);

console.log(`Viocode listening on http://${config.host}:${config.port}`);
console.log(`Data file: ${path.join(config.dataDir, "viocode.sqlite")}`);
