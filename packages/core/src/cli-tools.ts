import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const CLI_TOOL_NAMES = ["viocode-github", "viocode-bitbucket", "viocode-git-askpass"] as const;

export function defaultCliToolsDir(root: string): string {
  return path.join(root, "cli-tools");
}

export function installCliTools(toolsDir: string): string {
  mkdirSync(toolsDir, { recursive: true });
  writeExecutable(path.join(toolsDir, "viocode-github"), githubHelperSource());
  writeExecutable(path.join(toolsDir, "viocode-bitbucket"), bitbucketHelperSource());
  writeExecutable(path.join(toolsDir, "viocode-git-askpass"), askpassSource());
  return toolsDir;
}

function writeExecutable(file: string, source: string): void {
  writeFileSync(file, source, { mode: 0o755 });
  chmodSync(file, 0o755);
}

function githubHelperSource(): string {
  return `#!/usr/bin/env node
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const apiBase = (process.env.GITHUB_API_BASE_URL || "https://api.github.com").replace(/\\/$/, "");
const [command, ...rest] = process.argv.slice(2);

function fail(message, code = 1) {
  process.stderr.write(message + "\\n");
  process.exit(code);
}

function present(name) {
  return process.env[name] ? "set" : "unset";
}

async function github(pathname) {
  if (!token) fail("GITHUB_TOKEN is not set in this job environment.");
  const response = await fetch(apiBase + pathname, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "User-Agent": "viocode-github",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  const text = await response.text();
  if (!response.ok) fail("GitHub request failed (" + response.status + "): " + text.slice(0, 400));
  return text;
}

function usage() {
  fail("Usage: viocode-github env | whoami | repos | repo owner/name");
}

async function main() {
  if (!command || command === "help" || command === "--help") usage();
  if (command === "env") {
    process.stdout.write("GITHUB_TOKEN=" + present("GITHUB_TOKEN") + "\\n");
    process.stdout.write("GH_TOKEN=" + present("GH_TOKEN") + "\\n");
    return;
  }
  if (command === "whoami") {
    const parsed = JSON.parse(await github("/user"));
    process.stdout.write(JSON.stringify({ login: parsed.login, id: parsed.id, name: parsed.name ?? null }, null, 2) + "\\n");
    return;
  }
  if (command === "repos") {
    const parsed = JSON.parse(await github("/user/repos?per_page=50&sort=updated"));
    const rows = Array.isArray(parsed)
      ? parsed.map((item) => ({ full_name: item.full_name, private: item.private, html_url: item.html_url }))
      : parsed;
    process.stdout.write(JSON.stringify(rows, null, 2) + "\\n");
    return;
  }
  if (command === "repo") {
    const fallback = process.env.GITHUB_OWNER && process.env.GITHUB_REPO
      ? process.env.GITHUB_OWNER + "/" + process.env.GITHUB_REPO
      : "";
    const spec = rest[0] || fallback;
    if (!spec || !spec.includes("/")) fail("Pass owner/name, or set GITHUB_OWNER and GITHUB_REPO.");
    const parsed = JSON.parse(await github("/repos/" + spec));
    process.stdout.write(JSON.stringify({
      full_name: parsed.full_name,
      private: parsed.private,
      default_branch: parsed.default_branch,
      html_url: parsed.html_url,
      description: parsed.description ?? null,
    }, null, 2) + "\\n");
    return;
  }
  usage();
}

main().catch((error) => fail(error instanceof Error ? error.message : "GitHub helper failed."));
`;
}

function bitbucketHelperSource(): string {
  return `#!/usr/bin/env node
const token = process.env.BITBUCKET_TOKEN || process.env.BITBUCKET_SERVER_TOKEN || "";
const username = process.env.BITBUCKET_USERNAME || "";
const cloudBase = (process.env.BITBUCKET_API_BASE_URL || "https://api.bitbucket.org/2.0").replace(/\\/$/, "");
const serverBase = (process.env.BITBUCKET_SERVER_BASE_URL || "").replace(/\\/$/, "");
const [command, ...rest] = process.argv.slice(2);

function fail(message, code = 1) {
  process.stderr.write(message + "\\n");
  process.exit(code);
}

function present(name) {
  return process.env[name] ? "set" : "unset";
}

function authHeader() {
  if (!token) fail("BITBUCKET_TOKEN or BITBUCKET_SERVER_TOKEN is not set in this job environment.");
  if (username) return "Basic " + Buffer.from(username + ":" + token).toString("base64");
  return "Bearer " + token;
}

async function bitbucket(url) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      Authorization: authHeader(),
      "User-Agent": "viocode-bitbucket",
    },
  });
  const text = await response.text();
  if (!response.ok) fail("Bitbucket request failed (" + response.status + "): " + text.slice(0, 400));
  return text;
}

function usage() {
  fail("Usage: viocode-bitbucket env | whoami | repos | repo workspace/slug");
}

async function main() {
  if (!command || command === "help" || command === "--help") usage();
  if (command === "env") {
    process.stdout.write("BITBUCKET_TOKEN=" + present("BITBUCKET_TOKEN") + "\\n");
    process.stdout.write("BITBUCKET_SERVER_TOKEN=" + present("BITBUCKET_SERVER_TOKEN") + "\\n");
    process.stdout.write("BITBUCKET_USERNAME=" + present("BITBUCKET_USERNAME") + "\\n");
    return;
  }
  if (command === "whoami") {
    if (process.env.BITBUCKET_SERVER_TOKEN && serverBase) {
      const body = await bitbucket(serverBase + "/rest/api/1.0/users/" + encodeURIComponent(username || "~"));
      process.stdout.write(body.endsWith("\\n") ? body : body + "\\n");
      return;
    }
    const parsed = JSON.parse(await bitbucket(cloudBase + "/user"));
    process.stdout.write(JSON.stringify({ username: parsed.username, display_name: parsed.display_name, uuid: parsed.uuid }, null, 2) + "\\n");
    return;
  }
  if (command === "repos") {
    if (process.env.BITBUCKET_SERVER_TOKEN && serverBase) {
      const project = process.env.BITBUCKET_SERVER_PROJECT;
      if (!project) fail("Set BITBUCKET_SERVER_PROJECT to list repositories.");
      const body = await bitbucket(serverBase + "/rest/api/1.0/projects/" + encodeURIComponent(project) + "/repos");
      process.stdout.write(body.endsWith("\\n") ? body : body + "\\n");
      return;
    }
    const workspace = process.env.BITBUCKET_WORKSPACE;
    const pathname = workspace ? "/repositories/" + encodeURIComponent(workspace) : "/repositories?role=member";
    const body = await bitbucket(cloudBase + pathname);
    process.stdout.write(body.endsWith("\\n") ? body : body + "\\n");
    return;
  }
  if (command === "repo") {
    const spec = rest[0] || "";
    if (process.env.BITBUCKET_SERVER_TOKEN && serverBase) {
      const project = process.env.BITBUCKET_SERVER_PROJECT;
      const repo = spec.includes("/") ? spec.split("/")[1] : spec || process.env.BITBUCKET_SERVER_REPO;
      if (!project || !repo) fail("Pass project/repo or set BITBUCKET_SERVER_PROJECT and BITBUCKET_SERVER_REPO.");
      const body = await bitbucket(serverBase + "/rest/api/1.0/projects/" + encodeURIComponent(project) + "/repos/" + encodeURIComponent(repo));
      process.stdout.write(body.endsWith("\\n") ? body : body + "\\n");
      return;
    }
    const workspace = spec.includes("/") ? spec.split("/")[0] : process.env.BITBUCKET_WORKSPACE;
    const repo = spec.includes("/") ? spec.split("/")[1] : spec || process.env.BITBUCKET_REPO;
    if (!workspace || !repo) fail("Pass workspace/slug or set BITBUCKET_WORKSPACE and BITBUCKET_REPO.");
    const body = await bitbucket(cloudBase + "/repositories/" + encodeURIComponent(workspace) + "/" + encodeURIComponent(repo));
    process.stdout.write(body.endsWith("\\n") ? body : body + "\\n");
    return;
  }
  usage();
}

main().catch((error) => fail(error instanceof Error ? error.message : "Bitbucket helper failed."));
`;
}

function askpassSource(): string {
  return `#!/bin/sh
prompt="$1"
case "$prompt" in
  *[Uu]sername*)
    if [ -n "\${BITBUCKET_USERNAME:-}" ]; then
      printf '%s\\n' "$BITBUCKET_USERNAME"
    else
      printf '%s\\n' "x-access-token"
    fi
    ;;
  *)
    if [ -n "\${GITHUB_TOKEN:-}" ]; then
      printf '%s\\n' "$GITHUB_TOKEN"
    elif [ -n "\${GH_TOKEN:-}" ]; then
      printf '%s\\n' "$GH_TOKEN"
    elif [ -n "\${BITBUCKET_TOKEN:-}" ]; then
      printf '%s\\n' "$BITBUCKET_TOKEN"
    elif [ -n "\${BITBUCKET_SERVER_TOKEN:-}" ]; then
      printf '%s\\n' "$BITBUCKET_SERVER_TOKEN"
    else
      exit 1
    fi
    ;;
esac
`;
}
