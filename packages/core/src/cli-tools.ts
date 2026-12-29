import { chmodSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

export const CLI_TOOL_NAMES = ["viocode-github", "viocode-bitbucket", "viocode-git-credential"] as const;

export function defaultCliToolsDir(root: string): string {
  return path.join(root, "cli-tools");
}

export function writeJobSecretsFile(toolsRoot: string, secrets: Record<string, string>): string {
  const dir = path.join(toolsRoot, "job-secrets");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${randomBytes(8).toString("hex")}.json`);
  writeFileSync(file, `${JSON.stringify(secrets)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

export function installCliTools(toolsDir: string): string {
  mkdirSync(toolsDir, { recursive: true });
  writeExecutable(path.join(toolsDir, "viocode-github"), githubHelperSource());
  writeExecutable(path.join(toolsDir, "viocode-bitbucket"), bitbucketHelperSource());
  writeExecutable(path.join(toolsDir, "viocode-git-credential"), gitCredentialSource());
  try {
    unlinkSync(path.join(toolsDir, "viocode-git-askpass"));
  } catch {
    // Older jobs may have left the unscoped askpass helper behind.
  }
  return toolsDir;
}

function writeExecutable(file: string, source: string): void {
  writeFileSync(file, source, { mode: 0o755 });
  chmodSync(file, 0o755);
}

function helperSecretLoader(): string {
  return `function jobSecrets() {
  const file = process.env.VIOCODE_JOB_SECRETS || "";
  if (!file) return {};
  try {
    return JSON.parse(require("fs").readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}
`;
}

function githubHelperSource(): string {
  return `#!/usr/bin/env node
${helperSecretLoader()}const secrets = jobSecrets();
const token = secrets.GITHUB_TOKEN || secrets.GH_TOKEN || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const apiBase = (process.env.VIOCODE_GITHUB_API_BASE || "https://api.github.com").replace(/\\/$/, "");
const [command, ...rest] = process.argv.slice(2);
const OWNER_REPO = /^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/;
const SAFE_PATH = /^(?!.*(?:^|\\/)\\.\\.(?:\\/|$))[A-Za-z0-9._\\/-]*$/;

function fail(message, code = 1) {
  process.stderr.write(message + "\\n");
  process.exit(code);
}

function present(name) {
  return secrets[name] || process.env[name] ? "set" : "unset";
}

function requireRepo(spec) {
  const fallback = process.env.GITHUB_OWNER && process.env.GITHUB_REPO
    ? process.env.GITHUB_OWNER + "/" + process.env.GITHUB_REPO
    : "";
  const value = spec || fallback;
  if (!OWNER_REPO.test(value)) fail("Pass a valid owner/name.");
  return value;
}

function requirePath(value, allowEmpty = false) {
  const pathValue = value || "";
  if (!pathValue) {
    if (allowEmpty) return "";
    fail("Pass a repository path.");
  }
  if (pathValue.startsWith("/") || pathValue.includes("\\\\") || !SAFE_PATH.test(pathValue)) {
    fail("Repository paths must be relative and must not contain ..");
  }
  return pathValue;
}

async function github(pathname) {
  if (!token) fail("GITHUB_TOKEN is not set in this job environment.");
  if (!pathname.startsWith("/")) fail("GitHub API paths must start with /.");
  if (pathname.includes("://") || pathname.includes("..")) fail("GitHub API path is not allowed.");
  const url = new URL(apiBase + pathname);
  if (url.protocol !== "https:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    fail("GitHub helper only talks to api.github.com.");
  }
  if (url.hostname !== "api.github.com" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    fail("GitHub helper only talks to api.github.com.");
  }
  const response = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "User-Agent": "viocode-github",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  const text = await response.text();
  if (!response.ok) fail("GitHub request failed (" + response.status + "): " + text.slice(0, 400));
  return { text, link: response.headers.get("link") || "" };
}

function usage() {
  fail("Usage: viocode-github env | whoami | repos | search-repos QUERY | repo owner/name | file owner/name path | dir owner/name [path] | branches owner/name | issues owner/name | issue owner/name NUMBER | prs owner/name | pr owner/name NUMBER | api /path");
}

async function main() {
  if (!command || command === "help" || command === "--help") usage();
  if (command === "env") {
    process.stdout.write("GITHUB_TOKEN=" + present("GITHUB_TOKEN") + "\\n");
    process.stdout.write("GH_TOKEN=" + present("GH_TOKEN") + "\\n");
    return;
  }
  if (command === "whoami") {
    const parsed = JSON.parse((await github("/user")).text);
    process.stdout.write(JSON.stringify({ login: parsed.login, id: parsed.id, name: parsed.name ?? null }, null, 2) + "\\n");
    return;
  }
  if (command === "repos") {
    const rows = [];
    for (let page = 1; page <= 10; page += 1) {
      const parsed = JSON.parse((await github("/user/repos?per_page=100&sort=updated&page=" + page)).text);
      if (!Array.isArray(parsed) || parsed.length === 0) break;
      for (const item of parsed) rows.push({ full_name: item.full_name, private: item.private, html_url: item.html_url });
      if (parsed.length < 100) break;
    }
    process.stdout.write(JSON.stringify(rows, null, 2) + "\\n");
    return;
  }
  if (command === "search-repos") {
    const query = rest.join(" ").trim();
    if (!query) fail("Pass a search query.");
    const parsed = JSON.parse((await github("/search/repositories?q=" + encodeURIComponent(query) + "&per_page=20")).text);
    const rows = Array.isArray(parsed.items)
      ? parsed.items.map((item) => ({ full_name: item.full_name, private: item.private, html_url: item.html_url }))
      : parsed;
    process.stdout.write(JSON.stringify(rows, null, 2) + "\\n");
    return;
  }
  if (command === "repo") {
    const parsed = JSON.parse((await github("/repos/" + requireRepo(rest[0]))).text);
    process.stdout.write(JSON.stringify({
      full_name: parsed.full_name,
      private: parsed.private,
      default_branch: parsed.default_branch,
      html_url: parsed.html_url,
      description: parsed.description ?? null,
    }, null, 2) + "\\n");
    return;
  }
  if (command === "file") {
    const repo = requireRepo(rest[0]);
    const filePath = requirePath(rest[1]);
    const parsed = JSON.parse((await github("/repos/" + repo + "/contents/" + filePath)).text);
    if (Array.isArray(parsed) || parsed.type !== "file") fail("That path is not a file.");
    const content = parsed.encoding === "base64" ? Buffer.from(parsed.content || "", "base64").toString("utf8") : String(parsed.content || "");
    process.stdout.write(content.endsWith("\\n") ? content : content + "\\n");
    return;
  }
  if (command === "dir") {
    const repo = requireRepo(rest[0]);
    const dirPath = requirePath(rest[1], true);
    const suffix = dirPath ? "/" + dirPath : "";
    const parsed = JSON.parse((await github("/repos/" + repo + "/contents" + suffix)).text);
    const rows = Array.isArray(parsed)
      ? parsed.map((item) => ({ name: item.name, path: item.path, type: item.type, size: item.size }))
      : parsed;
    process.stdout.write(JSON.stringify(rows, null, 2) + "\\n");
    return;
  }
  if (command === "branches") {
    const parsed = JSON.parse((await github("/repos/" + requireRepo(rest[0]) + "/branches?per_page=100")).text);
    const rows = Array.isArray(parsed) ? parsed.map((item) => ({ name: item.name, sha: item.commit?.sha })) : parsed;
    process.stdout.write(JSON.stringify(rows, null, 2) + "\\n");
    return;
  }
  if (command === "issues") {
    const parsed = JSON.parse((await github("/repos/" + requireRepo(rest[0]) + "/issues?per_page=50&state=open")).text);
    const rows = Array.isArray(parsed)
      ? parsed.filter((item) => !item.pull_request).map((item) => ({ number: item.number, title: item.title, state: item.state, html_url: item.html_url }))
      : parsed;
    process.stdout.write(JSON.stringify(rows, null, 2) + "\\n");
    return;
  }
  if (command === "issue") {
    const number = rest[1] || "";
    if (!/^[0-9]+$/.test(number)) fail("Pass an issue number.");
    const parsed = JSON.parse((await github("/repos/" + requireRepo(rest[0]) + "/issues/" + number)).text);
    process.stdout.write(JSON.stringify({ number: parsed.number, title: parsed.title, state: parsed.state, body: parsed.body, html_url: parsed.html_url }, null, 2) + "\\n");
    return;
  }
  if (command === "prs") {
    const parsed = JSON.parse((await github("/repos/" + requireRepo(rest[0]) + "/pulls?per_page=50&state=open")).text);
    const rows = Array.isArray(parsed)
      ? parsed.map((item) => ({ number: item.number, title: item.title, state: item.state, html_url: item.html_url }))
      : parsed;
    process.stdout.write(JSON.stringify(rows, null, 2) + "\\n");
    return;
  }
  if (command === "pr") {
    const number = rest[1] || "";
    if (!/^[0-9]+$/.test(number)) fail("Pass a pull request number.");
    const parsed = JSON.parse((await github("/repos/" + requireRepo(rest[0]) + "/pulls/" + number)).text);
    process.stdout.write(JSON.stringify({ number: parsed.number, title: parsed.title, state: parsed.state, body: parsed.body, html_url: parsed.html_url }, null, 2) + "\\n");
    return;
  }
  if (command === "api") {
    const apiPath = rest[0] || "";
    if (!apiPath.startsWith("/")) fail("Pass a GET path that starts with /.");
    const result = await github(apiPath);
    process.stdout.write(result.text.endsWith("\\n") ? result.text : result.text + "\\n");
    return;
  }
  usage();
}

main().catch((error) => fail(error instanceof Error ? error.message : "GitHub helper failed."));
`;
}

function bitbucketHelperSource(): string {
  return `#!/usr/bin/env node
${helperSecretLoader()}const secrets = jobSecrets();
const token = secrets.BITBUCKET_TOKEN || secrets.BITBUCKET_SERVER_TOKEN || process.env.BITBUCKET_TOKEN || process.env.BITBUCKET_SERVER_TOKEN || "";
const username = secrets.BITBUCKET_USERNAME || process.env.BITBUCKET_USERNAME || "";
const cloudBase = "https://api.bitbucket.org/2.0";
const serverBase = (secrets.BITBUCKET_SERVER_BASE_URL || process.env.BITBUCKET_SERVER_BASE_URL || "").replace(/\\/$/, "");
const [command, ...rest] = process.argv.slice(2);

function fail(message, code = 1) {
  process.stderr.write(message + "\\n");
  process.exit(code);
}

function present(name) {
  return secrets[name] || process.env[name] ? "set" : "unset";
}

function authHeader() {
  if (!token) fail("BITBUCKET_TOKEN or BITBUCKET_SERVER_TOKEN is not set in this job environment.");
  if (username) return "Basic " + Buffer.from(username + ":" + token).toString("base64");
  return "Bearer " + token;
}

async function bitbucket(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") fail("Bitbucket helper only talks to HTTPS hosts.");
  const response = await fetch(parsed, {
    method: "GET",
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

function gitCredentialSource(): string {
  return `#!/usr/bin/env node
${helperSecretLoader()}const secrets = jobSecrets();
const chunks = [];
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => {
  const fields = {};
  for (const line of Buffer.concat(chunks).toString("utf8").split(/\\r?\\n/)) {
    const index = line.indexOf("=");
    if (index > 0) fields[line.slice(0, index)] = line.slice(index + 1);
  }
  if ((fields.protocol || "") !== "https") process.exit(0);
  const host = (fields.host || "").toLowerCase();
  const githubToken = secrets.GITHUB_TOKEN || secrets.GH_TOKEN || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
  if (host === "github.com" && githubToken) {
    process.stdout.write("username=x-access-token\\npassword=" + githubToken + "\\n");
    return;
  }
  const bitbucketToken = secrets.BITBUCKET_TOKEN || process.env.BITBUCKET_TOKEN || "";
  const bitbucketUser = secrets.BITBUCKET_USERNAME || process.env.BITBUCKET_USERNAME || "x-token-auth";
  if (host === "bitbucket.org" && bitbucketToken) {
    process.stdout.write("username=" + bitbucketUser + "\\npassword=" + bitbucketToken + "\\n");
    return;
  }
  const serverBase = secrets.BITBUCKET_SERVER_BASE_URL || process.env.BITBUCKET_SERVER_BASE_URL || "";
  const serverToken = secrets.BITBUCKET_SERVER_TOKEN || process.env.BITBUCKET_SERVER_TOKEN || "";
  try {
    const serverHost = serverBase ? new URL(serverBase).hostname.toLowerCase() : "";
    if (serverHost && host === serverHost && serverToken) {
      process.stdout.write("username=" + bitbucketUser + "\\npassword=" + serverToken + "\\n");
    }
  } catch {
    process.exit(0);
  }
});
`;
}
