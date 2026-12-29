import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "packages/runner/bundle");
const outfile = path.join(outDir, "viocode-runner.mjs");
const archive = path.join(outDir, "bundle.tgz");

mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "packages/runner/src/cli.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile,
  banner: {
    js: 'import { createRequire as __viocodeCreateRequire } from "node:module"; const require = __viocodeCreateRequire(import.meta.url);',
  },
  alias: {
    "@viocode/core": path.join(root, "packages/core/src/index.ts"),
  },
  external: ["bufferutil", "utf-8-validate"],
  logLevel: "info",
});

writeFileSync(path.join(outDir, "VERSION"), "0.4.0\n");
rmSync(archive, { force: true });
const packed = spawnSync("tar", ["-czf", archive, "-C", outDir, "viocode-runner.mjs", "VERSION"], { stdio: "inherit" });
if (packed.status !== 0) {
  process.exit(packed.status ?? 1);
}
