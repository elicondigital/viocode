import { existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const coreDist = path.join(root, "packages/core/dist/index.js");

if (!existsSync(coreDist)) {
  const built = spawnSync("npm", ["run", "build", "-w", "@viocode/core"], {
    cwd: root,
    stdio: "inherit",
  });
  if (built.status !== 0) process.exit(built.status ?? 1);
}

const tsxBin = path.join(root, "node_modules", ".bin", "tsx");
const child = spawn(tsxBin, ["packages/runner/src/cli.ts", ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
});

child.on("exit", (code) => {
  process.exit(code ?? 0);
});
