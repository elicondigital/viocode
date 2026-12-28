import { mkdirSync } from "node:fs";
import path from "node:path";
import { openConfiguredDatabase } from "../packages/db/src/index.ts";
import { loadConfig } from "../apps/server/src/config.ts";

const config = loadConfig();
mkdirSync(config.dataDir, { recursive: true });
const handle = await openConfiguredDatabase({
  databaseFile: path.join(config.dataDir, "viocode.sqlite"),
  databaseUrl: config.databaseUrl,
});
await handle.close();
console.log(config.databaseUrl ? "Postgres schema is ready." : `SQLite schema is ready at ${path.join(config.dataDir, "viocode.sqlite")}`);
