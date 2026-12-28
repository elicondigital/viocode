import { spawn } from "node:child_process";

function run(script, workspace) {
  return spawn("npm", ["run", script, "-w", workspace], {
    stdio: "inherit",
  });
}

const server = run("dev", "@viocode/server");
const web = run("dev", "@viocode/web");

function shutdown(code) {
  server.kill("SIGTERM");
  web.kill("SIGTERM");
  process.exit(code);
}

for (const child of [server, web]) {
  child.on("exit", (code) => {
    if (code && code !== 0) shutdown(code);
  });
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
