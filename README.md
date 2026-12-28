# Viocode

Open-source agentic development environment. [viocode.dev](https://viocode.dev)

Viocode is a self-hosted workspace where people and coding agents share one timeline. A guardrailed software factory runs the agent. A review-first diff sits beside the conversation. A native Kanban board tracks the work, with Jira available as an optional adapter.

This repository is the Milestone 3 control plane: GitHub and Bitbucket pull requests, approval-gated push, optional two-way Jira sync, and user accounts. It is meant to be run by you, not as a hosted Grok Build app.

## Two layers

1. **Desktop app and local runner (`apps/desktop`).** Runs on your computer so it can spawn local CLI agents (Claude Code, Codex, OpenCode), manage isolated `git worktree`s against your repos, and connect to any Viocode control plane URL.
2. **Self-hostable control plane (`apps/server`).** Stores accounts, provider settings, agent profiles, rooms, kanban boards, diffs, reviews, and semantic memories. Use SQLite for zero-config local dev, or Postgres plus Qdrant in Docker.

You can run everything on one machine, or later point the desktop app at a hosted Viocode cloud.

## Pillars

### Guardrailed software factory

Each card gets an isolated `git worktree` and a branch (`viocode/card-<id>`). `guardrails.yaml` in the target repository decides which paths an agent may touch, which checks must pass, how large a run may grow, and which actions wait for a person. Push and opening a pull request are held by default. See [`guardrails.example.yaml`](guardrails.example.yaml).

### Multiplayer rooms

A room is a card, a channel, or a direct message. All three share one message table and one WebSocket stream. Messages, inline review comments, and push approvals are attributed to the signed-in user. Mention `@mock` for the built-in local agent, `@claude`, `@codex`, or `@opencode` for those CLIs, or a custom handle such as `@backend` after you create that agent profile.

### Review-first diffs

The card view shows the real worktree diff next to the chat. Click a line to leave an inline review comment. When `guardrails.yaml` holds push and pull request, the Review panel shows **Approve Push & Open PR** and **Reject**. After approval, Viocode pushes `viocode/card-<id>` and opens or updates the GitHub or Bitbucket pull request. **Sync PR Comments & Status** pulls review comments and checks back into the card room.

### Native Kanban, optional Jira

Backlog, In Progress, Review, and Done live in Viocode. The board is the source of truth. Jira is an optional `IssueTrackerAdapter` with pull, push, or bidirectional sync, a **Sync Now** button, and an optional background interval.

## Architecture

```
desktop app (optional)
  |  local CLI spawn, folder picker, control plane URL
  v
browser or Electron
  |  HTTP /api   WebSocket /ws
  v
apps/server  (control plane + local runner)
  |-- Room hub
  |-- Agent registry (mock, CLI, API)
  |-- Worktree manager
  |-- Memory store (Qdrant or cosine fallback)
  |-- Guardrail evaluator
  v
SQLite                 or Postgres + Qdrant
```

The full spec is in [docs/architecture.md](docs/architecture.md).

## Repository layout

| Path | Role |
| --- | --- |
| `packages/core` | Types, Zod schemas, mention router, guardrail evaluator, diff parser, provider interfaces |
| `packages/db` | Drizzle schema for SQLite, matching Postgres schema, SQLite and Postgres clients |
| `apps/server` | HTTP and WebSocket API, agent runner, worktrees, memory, seeded local workspace |
| `apps/web` | React, Vite, and Tailwind UI |
| `apps/desktop` | Electron shell around the web UI, with local folder picking and CLI detection |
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

Open Settings to attach a local git repository, detect CLIs, and store API keys. Open Agents to create a profile such as `@backend`, choose `cli-claude` or `api-claude`, add instructions, and set env vars such as `BITBUCKET_TOKEN`. Open a card and send `@mock draft a fix`.

### Desktop

```bash
npm run desktop
```

`make desktop` does the same. The Electron shell wraps the web UI, can boot the local server, and exposes a folder picker plus CLI detection. `npm run dev`, `npm run build`, and `npm test` stay headless-safe and do not launch Electron.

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

This starts PostgreSQL, Qdrant, and the Viocode server. Schema migrations run automatically on server startup. Docker sets `VIOCODE_AUTH_MODE=required`, so register the first account at http://localhost:8787.

```bash
make logs
make migrate
make down
```

`make dev`, `make test`, `make typecheck`, and `make build` wrap the matching npm scripts.

The older single-container SQLite compose file is replaced by this stack. If you only want the Node process, keep using `npm run dev` or `npm start`.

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
| `GITHUB_TOKEN`, `GITHUB_OWNER`, `GITHUB_REPO` | Optional live GitHub diffs. Prefer per-project Git settings in the UI. |
| `BITBUCKET_*` / `BITBUCKET_SERVER_*` | Optional Bitbucket Cloud or Server diffs. |
| `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_PROJECT_KEY` | Optional Jira fallback. Prefer per-project Jira settings in the UI. |

CLI adapters do not shell out through a string. They spawn `claude`, `codex`, or `opencode` when that binary is on `PATH`. If it is missing, the room gets a clear failure instead of a fake reply. API adapters stream from Anthropic or OpenAI-compatible endpoints when a key is stored in Settings.

Secrets are never returned raw. The API sends masked previews only.

## Milestone roadmap

1. **Scaffold.** Rooms, board, mock streaming, guardrail evaluator, provider interfaces, SQLite.
2. **Factory execution (this milestone).** Worktrees, local and API providers, agent profiles, semantic memory, real diffs, inline review, desktop shell, Docker Postgres and Qdrant.
3. **Live review, Jira, and accounts (this milestone).** Approval-gated GitHub and Bitbucket push and pull requests, optional two-way Jira sync, and local or required auth.
4. **Hosted cloud.** Organizations on `organization_id`, and hosted runners. The self-hosted path stays the default for this repo.

## License

MIT, copyright Elicon Digital. See [LICENSE](LICENSE).
