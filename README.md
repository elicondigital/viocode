# Viocode

Open-source agentic development environment. [viocode.dev](https://viocode.dev)

Viocode is a self-hosted workspace where people and coding agents share one timeline. A guardrailed software factory runs the agent. A review-first diff sits beside the conversation. A native Kanban board tracks the work, with Jira available as an optional adapter.

This repository is the v0.1 scaffold: the product model, the local API, a working mock agent, and the UI shell. It is meant to be run by you, not as a hosted service.

## Pillars

### Guardrailed software factory

Each card plans an isolated `git worktree` and a branch. `guardrails.yaml` in the target repository decides which paths an agent may touch, which checks must pass, how large a run may grow, and which actions wait for a person. Push and opening a pull request are held by default. See [`guardrails.example.yaml`](guardrails.example.yaml).

### Multiplayer rooms

A room is a card, a channel, or a direct message. All three share one message table and one WebSocket stream. Mention `@mock` for the built-in local agent, or `@claude`, `@codex`, or `@opencode` to hand the prompt to that CLI when it is installed. A standalone room can be promoted to a card without losing its timeline.

### Review-first diffs

GitHub, Bitbucket Cloud, and Bitbucket Server sit behind one `GitProvider`. The card view shows the diff next to the chat. Until credentials are configured, the panel renders a local preview and says so.

### Native Kanban, optional Jira

Backlog, In Progress, Review, and Done live in Viocode. The board is the source of truth. Jira is an `IssueTrackerAdapter` you can turn on per project. The product works with the adapter unset.

## Architecture

One Node process serves the HTTP API, the WebSocket fanout, and (in production) the built web client. SQLite is the default database. The Drizzle schema has a Postgres twin so a later hosted deployment can add organizations without reshaping the tables. `projects.organization_id` is already there and stays null for a self-hosted install.

```
browser
  |  HTTP /api   WebSocket /ws
  v
apps/server
  |-- Room hub
  |-- Agent registry (mock, Claude Code, Codex, OpenCode)
  |-- Guardrail evaluator
  |-- GitProvider (GitHub, Bitbucket Cloud, Bitbucket Server)
  |-- IssueTrackerAdapter (native, Jira)
  v
SQLite  (Postgres schema is ready, not the default runtime)
```

The full v1 spec is in [docs/architecture.md](docs/architecture.md).

## Repository layout

| Path | Role |
| --- | --- |
| `packages/core` | Types, Zod schemas, mention router, guardrail evaluator, diff parser, provider interfaces |
| `packages/db` | Drizzle schema for SQLite, matching Postgres schema, SQLite client |
| `apps/server` | HTTP and WebSocket API, agent runner, seeded local workspace |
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

The dev server seeds a Viocode project, four cards, an Engineering channel, and a Mock DM. Open a card and send `@mock draft a fix`. The mock agent streams into the room, then the guardrail summary records an allow, a deny, and an approval hold.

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
docker compose up --build
```

Open http://localhost:8787. The SQLite file is stored in the `viocode-data` volume.

### Configuration

Copy `.env.example` if you want to override the host, port, data directory, or provider credentials. The interesting switches:

| Variable | Purpose |
| --- | --- |
| `VIOCODE_DATA_DIR` | Directory for `viocode.sqlite` |
| `VIOCODE_REPO_ROOT` | Git checkout the factory refers to. Defaults to this repository. |
| `VIOCODE_MATERIALIZE_WORKTREES` | Set to `1` to run `git worktree add` when a card is created. Default is off. |
| `GITHUB_TOKEN`, `GITHUB_OWNER`, `GITHUB_REPO` | Optional live GitHub diffs. The project `gitProvider` must be `github`. |
| `BITBUCKET_*` / `BITBUCKET_SERVER_*` | Optional Bitbucket Cloud or Server diffs. |
| `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_PROJECT_KEY` | Optional Jira sync. The project `issueTracker` must be `jira`. |

CLI adapters do not shell out through a string. They spawn `claude`, `codex`, or `opencode` when that binary is on `PATH`. If it is missing, the room gets a clear failure instead of a fake reply.

## Milestone roadmap

1. **Scaffold (this repository).** Rooms, board, mock streaming, guardrail evaluator, provider interfaces, SQLite.
2. **Factory execution.** Materialize a worktree per card, run an adapter inside it, and execute required checks before a push is even offered.
3. **Live review.** Read and comment on GitHub and Bitbucket pull requests from the diff panel, using the providers already in `packages/core`.
4. **Jira sync.** Two-way pull and push through `IssueTrackerAdapter`, with the status map in core.
5. **Presence and permissions.** More than one person in a room, sign-in, and per-project access.
6. **Hosted cloud.** Organizations on `organization_id`, Postgres, and hosted runners. The self-hosted SQLite path stays the default for this repo.

## License

MIT, copyright Elicon Digital. See [LICENSE](LICENSE).
