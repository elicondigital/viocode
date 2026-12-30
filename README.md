# Viocode

Open-source agentic development environment. [viocode.elicon.io](https://viocode.elicon.io)

Viocode is a self-hosted workspace where people and coding agents share one timeline. A guardrailed software factory runs the agent. A review-first diff sits beside the conversation. A native Kanban board tracks the work, with Jira available as an optional adapter.

This repository is the control plane plus a lightweight local CLI runner. It is meant to be run by you, not as a hosted Grok Build app. The future paid and enterprise hosted version is planned for [viocode.dev](https://viocode.dev).

## Two layers

1. **Web control plane (`apps/server` and `apps/web`).** A pure web app that works in desktop and mobile browsers. It stores accounts, provider settings, agent profiles, rooms, kanban boards, diffs, reviews, and semantic memories. Use SQLite for zero-config local dev, or Postgres plus Qdrant in Docker.
2. **Local CLI runner (`packages/runner`).** A small Node daemon, `viocode-runner`, that you start on the machine that already has Claude Code, Codex, or OpenCode. It opens an outbound WebSocket to the control plane, so you do not need port forwarding. It uses your own local subscriptions and never sends those subscription tokens to a remote server.

You can run everything on one machine with `npm run dev`. When a runner is connected, CLI jobs go to that runner. When no runner is connected, the control plane keeps the existing in-process local execution fallback.

## Pillars

### Guardrailed software factory

Each card gets an isolated `git worktree` and a branch (`viocode/card-<id>`). `guardrails.yaml` in the target repository decides which paths an agent may touch, which checks must pass, how large a run may grow, and which actions wait for a person. Push and opening a pull request are held by default. See [`guardrails.example.yaml`](guardrails.example.yaml).

### Multiplayer rooms

A room is a card, a channel, or a direct message. Cards and channels belong to a project. A direct message is a private one-to-one conversation between you and one agent or one teammate in the same organization. It is not tied to a board, stays in the sidebar when you switch projects, and works even when no project exists. All three share one message table and one WebSocket stream. The browser reconnects that socket after idle drops, shows Reconnecting while it recovers, and keeps a visible working or queued state for each agent. Messages, inline review comments, and push approvals are attributed to the signed-in user. In a channel or card room, mention `@mock` for the built-in local agent, `@claude`, `@codex`, or `@opencode` for those CLIs, or a custom handle such as `@backend` after you create that agent profile. In an agent DM, every message you send goes to that agent with no mention. In a teammate DM, no agent runs.

### Review-first diffs

The card view shows the real worktree diff next to the chat. Click a line to leave an inline review comment. When `guardrails.yaml` holds push and pull request, the Review panel shows **Approve Push & Open PR** and **Reject** only after the agent marks the work ready with `[[CARD:READY]]`. While a run is active or queued, the diff stays visible and approval or push is refused. If the agent finishes without that ready signal, **Push manually** remains available. Agents cannot push or open a pull request themselves. After a person approves, Viocode commits any leftover worktree changes, pushes `viocode/card-<id>`, and opens or updates the GitHub or Bitbucket pull request. When a runner holds the worktree, that runner performs the push. In hosted mode the approving user's own runner must be connected. **Sync PR Comments & Status** pulls review comments and checks back into the card room.

### Native Kanban, optional Jira

Backlog, In Progress, Review, and Done live in Viocode. The board is the source of truth. Each column shows the 20 most recently active cards, with Load more for the rest. Column counts stay at the full totals, and Filter searches every card. The sidebar Card rooms list shows the rooms with the latest message, agent run, or card change, and keeps the open card room visible. Jira is an optional `IssueTrackerAdapter` with pull, push, or bidirectional sync, a **Sync Now** button, and an optional background interval.

## Architecture

```
browser (desktop or mobile)
  |  HTTP /api   WebSocket /ws
  v
apps/server  (control plane)
  |-- Room hub
  |-- Runner registry (/ws/runner)
  |-- Agent registry (mock, CLI, API)
  |-- Worktree manager
  |-- Memory store (Qdrant or cosine fallback)
  |-- Guardrail evaluator
  ^
  |  outbound WebSocket /ws/runner
viocode-runner  (packages/runner)
  |-- detect claude, codex, opencode, git
  |-- local git worktree viocode/card-<id>
  |-- spawn the user's local CLI subscription
  v
SQLite                 or Postgres + Qdrant
```

The full spec is in [docs/architecture.md](docs/architecture.md).

## Repository layout

| Path | Role |
| --- | --- |
| `packages/core` | Types, Zod schemas, mention router, guardrail evaluator, diff parser, provider interfaces, runner protocol |
| `packages/db` | Drizzle schema for SQLite, matching Postgres schema, SQLite and Postgres clients |
| `packages/runner` | Lightweight `viocode-runner` CLI daemon |
| `apps/server` | HTTP and WebSocket API, runner registry, agent runner, worktrees, memory, seeded local workspace |
| `apps/web` | React, Vite, and Tailwind UI |
| `guardrails.example.yaml` | Copy-ready factory policy |

## Quickstart

Requires Node.js 22 or newer.

```bash
git clone https://github.com/elicondigital/viocode.git
cd viocode
npm install
npm run dev
```

- Web: http://localhost:5173
- API: http://localhost:8787

This path is zero-config. SQLite is the database. `VIOCODE_AUTH_MODE` defaults to `local`, so the local owner is signed in automatically. Semantic search uses a local hash embedding and in-database cosine similarity when Qdrant is not running.

Open Settings for your profile and your own runner, including the install, allow-folder, and uninstall commands. The sidebar runner card opens that runner section. Organization settings are admin only: members and invites, shared API keys, provider credentials, embeddings, and agent create, edit, and delete. Members can still see and use agents. Open a board and choose Board settings for that board's name, your folder on this computer, workflow, GitHub or Bitbucket, Jira, and agent roles. Each person sets their own folder. Any workspace member can rename a board from the project menu or Board settings. Owners and admins can delete a board from the same places. Deleting a board removes its cards, rooms, messages, workflow, integrations, agent roles, approvals, and saved folders. It cancels agent runs on that board. It does not change the code repository, worktrees, branches, or remote GitHub, Bitbucket, or Jira issues. Private direct messages stay in place. Use the folder button in the sidebar Projects section to create a group, then move a project into it from the project menu. The project menu is available even when no groups exist. Groups are shared in the organization. Deleting a group keeps its projects and leaves them ungrouped. Open Agents to view profiles such as `@backend`. Admins choose `cli-claude` or `api-claude`, add instructions, and set env vars such as `BITBUCKET_TOKEN`. Open a card and send `@mock draft a fix`. Open Direct Messages, pick an agent or teammate, and send a message. Agent DMs use your runner when one is connected. With no folder, the job uses the runner scratch directory.

To populate a local development workspace for screenshots, start the app and run `VIOCODE_DEMO_SEED=1 npm run demo-seed`. That script is opt-in and does not run on server start.

### Local runner

Install a permanent background runner from Personal settings. Copy the install command, which looks like:

```bash
curl -fsSL http://127.0.0.1:8787/runner/install.sh | sh -s -- --server http://127.0.0.1:8787 --token <token> --allow ~/Projects
```

That command downloads a self-contained runner bundle from the control plane, stores the token in `~/.config/viocode-runner/token` with owner-only permissions, and starts a per-user service. macOS uses launchd (`~/Library/LaunchAgents/io.viocode.runner.plist`). Linux uses a systemd user service (`~/.config/systemd/user/viocode-runner.service`). The service starts on login and restarts after crashes. Node.js 22 or newer is required. A git checkout and sudo are not required. Re-running the install command updates the existing install. After this install, the background runner can also update itself.

One runner can serve many projects. The install command no longer pins a repository. `--allow` sets the folders the runner may use. The default is `~/Projects` when that folder already exists. The installer does not create missing folders. The server cannot make the runner work outside those folders. Paths are resolved through symlinks before the check. The installer writes `~/.local/bin/viocode-runner`. Add another folder later with `~/.local/bin/viocode-runner allow /path/to/folder`. The running runner picks up the new folder automatically.

If you installed an older runner that used `--repo`, or a runner from before the permission controls, rerun the install command from Personal settings. Until you do, Viocode will not send a `--repo` runner work for a folder other than the one it still reports.

The installer keeps the `PATH` of the shell that ran it, adds the directory of the Node used at install, and then appends common fallbacks such as `~/.local/bin`, `~/.opencode/bin`, `~/.bun/bin`, `~/Library/pnpm`, and Homebrew. The runner also appends those fallbacks at startup, so a user's own `PATH` order still wins.

Logs:

- macOS: `~/Library/Logs/viocode-runner/runner.log`
- Linux: `~/.local/state/viocode-runner/runner.log`

Uninstall with the command in Personal settings, even when no fresh token is on screen:

```bash
curl -fsSL http://127.0.0.1:8787/runner/uninstall.sh | sh
```

If the control plane is offline, use the local copy left by the installer:

```bash
sh ~/.local/share/viocode-runner/uninstall.sh
```

Uninstall stops the service and removes the installed runner, service definition, stored config and token, and logs. It does not delete repositories or worktrees. Running it twice is harmless.

To run the runner in the foreground from a checkout:

```bash
npm run runner -- detect
npm run runner -- connect --server http://127.0.0.1:8787 --allow ~/Projects
```

`make runner ARGS="detect"` does the same. In `VIOCODE_AUTH_MODE=required`, pass `--token` from Personal settings or `/api/auth/tokens`.

The runner registers with `runner:hello`, heartbeats, reconnects with exponential backoff, creates or reuses `viocode/card-<id>` worktrees, streams CLI output, and returns `git status` plus `git diff`. A rejected token stops reconnecting so the service does not spin in a tight loop.

### Checks

```bash
npm test
npm run typecheck
npm run build
npm start
```

`npm start` serves the API and the built UI on port 8787.

### Docker

```bash
make up
```

This starts PostgreSQL, Qdrant, and the Viocode server. Schema migrations run automatically on server startup. Docker sets `VIOCODE_AUTH_MODE=required`, so register the first account at http://localhost:8787. Install a runner on the host with the install command in Personal settings. The control plane serves the installer and runner bundle, including when auth is required. Those download endpoints expose no secrets or tenant data.

```bash
make logs
make migrate
make down
```

`make dev`, `make test`, `make typecheck`, and `make build` wrap the matching npm scripts.

The older single-container SQLite compose file is replaced by this stack. If you only want the Node process, keep using `npm run dev` or `npm start`.

For a public hosted instance, see [docs/hosted.md](docs/hosted.md). That path is opt-in with `VIOCODE_HOSTED=1` and `docker-compose.prod.yml`. Sign in at `/login` and sign up at `/signup`.

### Configuration

Copy `.env.example` if you want to override the host, port, data directory, or provider credentials. The interesting switches:

| Variable | Purpose |
| --- | --- |
| `VIOCODE_DATA_DIR` | Directory for `viocode.sqlite` |
| `DATABASE_URL` | Postgres URL. Empty keeps SQLite. |
| `QDRANT_URL` | Qdrant URL for semantic memory. Empty uses the in-database fallback. |
| `VIOCODE_SECRET_KEY` | AES-256-GCM key material for API keys and agent env vars. A development fallback is used when unset, with a warning. |
| `VIOCODE_REPO_ROOT` | Git checkout the factory refers to. Defaults to this repository. |
| `VIOCODE_MATERIALIZE_WORKTREES` | Set to `0` to skip `git worktree add` on agent runs. Default is on. |
| `VIOCODE_AUTH_MODE` | `local` (default) auto-authenticates the local owner. `required` demands login. |
| `GITHUB_TOKEN`, `GITHUB_OWNER`, `GITHUB_REPO` | Optional live GitHub diffs. Prefer per-board Git settings in the UI. |
| `BITBUCKET_*` / `BITBUCKET_SERVER_*` | Optional Bitbucket Cloud or Server diffs. |
| `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_PROJECT_KEY` | Optional Jira fallback. Prefer per-board Jira settings in the UI. |

CLI adapters do not shell out through a string. They spawn `claude`, `codex`, or `opencode` when that binary is on `PATH`, either in process or on a connected runner. If it is missing, the room gets a clear failure instead of a fake reply. In a direct message that failure does not suggest `@mock`. API adapters stream from Anthropic or OpenAI-compatible endpoints when a key is stored in Organization settings.

CLI jobs get a permission level chosen by the runner. Chat in a DM or channel is capped at `read` even if the server asks for more. Card work uses the local maximum, which defaults to `full`. The stricter `workspace` level stays available locally. View or change the maximum with `~/.local/bin/viocode-runner permissions`, or `~/.local/bin/viocode-runner permissions read|workspace|full`. Default card work can edit files, run arbitrary shell including chains, pipes, `cd`, heredocs and temp files, and use package managers, test runners, docker, subagents, and the CLI's normal tools. Claude card work uses `--permission-mode auto` without pre-approving all of Bash, so the auto classifier still reviews commands. If auto is unavailable, the job falls back to `dontAsk` with unrestricted tools so it does not stall. Codex card work uses `danger-full-access` because `workspace-write` blocks Docker. OpenCode card work uses `--auto`. Chat stays read-only with `dontAsk` and a read-only command allowlist. Viocode does not default to Claude `bypassPermissions`, and it does not pass `--bare` or otherwise disable your Claude hooks or user settings. Optional CLI flags such as `--permission-prompts` are passed only when the installed CLI supports them. If an agent reports a permission denial, the room shows a hint about the local level or a stale runner.

Agent jobs are instructed to do the work inside Viocode, put findings in the room reply, and ignore user-level instructions that start detached sessions or drive an external terminal or agent manager. The CLI built-in subagent tools stay available. By default Viocode also blocks `hc`, `herdr`, `tmux`, `screen`, and nested `claude`, `codex`, or `opencode` launches. Add another blocked command on that computer with `~/.local/bin/viocode-runner block add <command>`. List or remove extras with `~/.local/bin/viocode-runner block` and `~/.local/bin/viocode-runner block remove <command>`. Ordinary project commands, tests, docker, and dev servers stay allowed.

Enforcement differs by CLI. Claude denies matching Bash commands through `--disallowedTools` for the command name and for exact absolute paths such as the location found on `PATH` and common install dirs. OpenCode denies the same names and exact paths in the job permission JSON. PATH shims are created only for blocked session tools that already exist on the base `PATH`, and never for `claude`, `codex`, or `opencode`, so a running CLI can still re-invoke itself and a missing CLI does not look installed. Nested CLI launches rely on the prompt and deny rules. Viocode starts the parent CLI by the path as found on `PATH`, without resolving version-manager symlinks. Codex has no job-scoped deny list that Viocode can set without rewriting `~/.codex`, so Codex relies on the prompt and those `PATH` shims. At the `full` level this is a guardrail, not a sandbox. A command wrapped in `sh -c`, or launched after `PATH` is reset, can still run.

When a job has `GITHUB_TOKEN`, the runner puts `viocode-github` on that job's `PATH`. The helper reads the token from the job environment and talks only to `api.github.com`. Agents can check whether the token is set, identify the user, list and search repositories, read a file or directory, list branches, issues, and pull requests, and make constrained GET requests. `gh` also reads `GITHUB_TOKEN` from the environment. Git over HTTPS uses a host-scoped credential helper for `github.com` and the Bitbucket host. Agent jobs also disable `git push` on `origin` for that process. The prompt lists available environment variable names and never includes values. Only secret-like values are redacted from output sent back to the server. Server-supplied env vars cannot override `PATH`, `NODE_OPTIONS`, or CLI config variables, and `GITHUB_API_BASE_URL` cannot redirect the helper token.

The installed background runner updates itself from the control plane when the published `viocode-runner.mjs` hash differs from the installed file. It checks on connect and about every 30 minutes, waits until no jobs are running, downloads and verifies the bundle, swaps it atomically, and restarts through the existing supervisor. If the new runner fails to start, the previous bundle is restored and that failed build is not installed again in a loop. Config, token, allowed folders, and the permission choice stay in place. Update now with `~/.local/bin/viocode-runner update`, which also restarts the background service. Opt out with `~/.local/bin/viocode-runner update --disable`. Personal settings shows the runner version.

If you installed an older runner that cannot update itself, the room, runner card, and Personal settings say so when that runner is used. Copy the install command from Personal settings and rerun it once. After that, later updates can happen automatically.

Secrets are never returned raw. The API sends masked previews only. Local CLI subscription tokens stay on the runner machine.

## Milestone roadmap

1. **Scaffold.** Rooms, board, mock streaming, guardrail evaluator, provider interfaces, SQLite.
2. **Factory execution.** Worktrees, local and API providers, agent profiles, semantic memory, real diffs, inline review, Docker Postgres and Qdrant.
3. **Live review, Jira, and accounts.** Approval-gated GitHub and Bitbucket push and pull requests, optional two-way Jira sync, and local or required auth.
4. **Local runner.** Replace the Electron shell with `viocode-runner`, an outbound WebSocket daemon that uses the user's own CLI subscriptions.
5. **Hosted cloud.** Organizations on `organization_id`, and a free hosted control plane at [app.viocode.dev](https://app.viocode.dev). The marketing site is [viocode.dev](https://viocode.dev). The self-hosted path stays the default for this repo.

## License

MIT, copyright Elicon Digital. See [LICENSE](LICENSE).
