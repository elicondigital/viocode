# Viocode architecture

Viocode splits into two layers so you can self-host everything or later connect the desktop app to a hosted control plane.

1. **Desktop app and local runner (`apps/desktop`).** Runs on the user's computer. It can spawn local CLI agents, pick a local git repository, manage worktrees, and talk to any control plane URL.
2. **Self-hostable control plane (`apps/server`).** Stores provider settings, agent profiles, rooms, kanban boards, diffs, review comments, and semantic memories. Zero-config dev uses SQLite plus an in-database vector fallback. The Docker stack uses Postgres and Qdrant.

A single Node process still serves the HTTP API, the WebSocket fanout, and (in production) the built web client. The desktop shell is optional.

## 1. The Room primitive

A room is the only conversation. `rooms.kind` is one of:

| Kind | Where it comes from | On the board |
| --- | --- | --- |
| `card` | Created with a Kanban card, or promoted from a standalone room | Yes, through `cards.room_id` |
| `channel` | Created from the Rooms list | No |
| `dm` | Created from the Direct list | No |

All three store messages in `messages` and stream over the same socket, `GET /ws?roomId=`. An agent is an author with `author_type = agent`.

### Mentions

`parseMentions` finds `@handles` that are not part of an email address. Routing now checks custom agent profiles first, then built-in aliases:

| Handle | Resolution |
| --- | --- |
| `@backend` and other profile handles | The matching `agents` row, then that profile's provider |
| `@agent`, `@mock` | `mock`, or the Mock profile when seeded |
| `@claude`, `@claude-code`, `@cli-claude` | `cli-claude` |
| `@api-claude` | `api-claude` |
| `@codex`, `@cli-codex` | `cli-codex` |
| `@api-codex`, `@api-openai` | OpenAI-compatible API adapters |
| `@opencode` | `cli-opencode` |
| anything else | Human mention, stored, not dispatched |

The runner passes the profile instructions, retrieved memories, and decrypted per-agent env vars into the adapter.

### Live streaming

The browser opens one WebSocket per open room. Frames stay `{ type: "ready" | "message" | "agent", ... }`. Posting a message is HTTP. The socket is the live fanout.

## 2. Providers and AgentAdapter

```ts
interface AgentAdapter {
  id: string;
  label: string;
  available(): Promise<boolean>;
  run(input: AgentRunInput, sink: AgentEventSink): Promise<AgentRunResult>;
}
```

| Id | Implementation |
| --- | --- |
| `mock` | In-process adapter. Writes a small file when a worktree cwd is set. |
| `cli-claude` | Spawns `claude` with args `["-p", prompt]`. |
| `cli-codex` | Spawns `codex` with args `["exec", prompt]`. |
| `cli-opencode` | Spawns `opencode` with args `["run", prompt]`. |
| `api-claude` | Anthropic Messages API streaming. |
| `api-openai`, `api-codex` | OpenAI Chat Completions streaming, with Responses as a fallback. |

CLI adapters use `spawn` with an argument array. Per-agent env vars are merged into that subprocess environment only.

`GET /api/providers/detect` reports which CLI binaries are on `PATH`. API keys live in `provider_configs`, encrypted with AES-256-GCM. The key is derived from `VIOCODE_SECRET_KEY`. A development fallback exists and the settings API returns a warning when it is in use. Responses never include the raw secret.

## 3. Custom agent profiles

`agents` stores name, unique handle, provider, model, and instructions. `agent_env_vars` stores encrypted values such as `BITBUCKET_TOKEN`. The Agents view is the CRUD UI. Room mentions resolve against these profiles and fall back to built-in adapters.

## 4. Semantic memory

`agent_memories` stores text, tags, metadata, source room or card, and an embedding JSON blob. `MemoryStore` embeds with OpenAI, Ollama, or a deterministic hash vector. When `QDRANT_URL` is set, vectors are indexed in Qdrant. Otherwise search is cosine similarity in the database, so `npm run dev` stays offline-friendly.

Before a run, the top memories are injected into the prompt. After a profiled run, a short memory is stored. The Agents view can add, delete, and search memories.

## 5. Guarded software factory

### Worktree per card

`planWorktree(cardId)` returns:

- `branchName`: `viocode/card-<id>`
- `worktreePath`: `.viocode/worktrees/<card id>`

`WorktreeManager` creates the worktree when a project has a git `repoRoot` and materialization is on. The agent runs with `cwd` set to that worktree. Guardrails then evaluate the real `git status` paths. The review panel reads the real `git diff`.

### guardrails.yaml

The loader reads `guardrails.yaml` from the repo root and falls back to `guardrails.example.yaml`. Path deny wins over allow. Budgets and approval gates still apply. Required checks are recorded as holds. Chat mentions do not run `npm test`.

## 6. Review-first diffs

`GET /api/cards/:id/review` prefers a worktree diff (`source: "worktree"`), then a configured Git provider, then the local preview.

`review_comments` stores inline comments anchored to file and line. `POST /api/cards/:id/comments` saves the comment and posts a linked message into the card room.

GitHub, Bitbucket Cloud, and Bitbucket Server remain behind `GitProvider`. Each project can store provider, base URL, owner or workspace, repo slug, default base branch, and an encrypted token. If the executing agent profile has `GITHUB_TOKEN` or `BITBUCKET_TOKEN`, that token is used for the push and pull request. Tokens are never written into git remote URLs on disk.

When `guardrails.yaml` requires approval for `push` or `open_pull_request`, the runner creates an `approval_requests` row. The Review panel shows Approve Push and Open PR, or Reject. Approval pushes the worktree branch with an HTTP extra header, opens or updates the pull request, stores `prUrl`, `prNumber`, and `prStatus` on the card, and posts a system message. Sync PR Comments and Status imports remote review comments and check state.

## 7. Data

SQLite is the default. Postgres is the Docker runtime and uses the same table names.

Tables added in this milestone:

- `provider_configs`
- `agents`
- `agent_env_vars`
- `agent_memories`
- `review_comments`
- `app_settings`
- `users`, `sessions`, `project_members`
- `project_git_integrations`
- `project_jira_configs`
- `approval_requests`

Existing tables stay: `projects`, `cards`, `rooms`, `messages`, `agent_runs`, `guardrail_events`. Cards also store `pull_request_status`, `external_tracker`, and `external_url`.

## 8. HTTP surface

The original board, room, and review routes remain. New routes include:

| Method | Path | Behavior |
| --- | --- | --- |
| GET, PATCH | `/api/settings` | Control plane URL and embedding settings |
| GET, PUT | `/api/providers` | Provider configs with masked secrets |
| GET | `/api/providers/detect` | Local CLI availability |
| GET, POST | `/api/agent-profiles` | List and create agents |
| GET, PATCH, DELETE | `/api/agent-profiles/:id` | Read, update, delete |
| PUT, DELETE | `/api/agent-profiles/:id/env` | Per-agent env vars |
| GET, POST | `/api/agent-profiles/:id/memories` | List and add memories |
| POST | `/api/agent-profiles/:id/memories/search` | Semantic search |
| POST | `/api/projects/:id/attach-repo` | Attach a local git checkout |
| GET, POST | `/api/cards/:id/comments` | Inline review comments |
| POST | `/api/auth/register`, `/login`, `/logout`, `/tokens` | Accounts, cookie sessions, desktop Bearer tokens |
| GET | `/api/auth/me` | Current user and auth mode |
| GET, PUT | `/api/projects/:id/git` | Per-project GitHub or Bitbucket settings, token masked |
| GET, PUT | `/api/projects/:id/jira` | Per-project Jira settings, token masked |
| POST | `/api/projects/:id/sync` | Native no-op or Jira pull, push, or bidirectional sync |
| GET | `/api/cards/:id/approval` | Current approval request |
| POST | `/api/cards/:id/approval/approve` | Approve, push, and open or update the pull request |
| POST | `/api/cards/:id/approval/reject` | Reject the pending push |
| POST | `/api/cards/:id/sync-pr` | Import pull request comments and status |

## 9. Desktop shell

`apps/desktop` is an Electron window around the web UI. It can start the local server, open a directory picker, and detect CLIs. `npm run desktop` and `make desktop` launch it. Headless `dev`, `build`, and `test` do not.

## 10. Jira sync

`JiraIssueTrackerAdapter` supports Jira Cloud REST v3 with email plus API token, and Jira Server or Data Center REST v2 with Bearer PAT or Basic auth. Pull sync upserts cards by `externalKey` and creates the card room once. Repeated syncs do not duplicate cards. Push sync transitions the linked issue through the configured column map when a card moves, and can post a comment.

## 11. Auth

`VIOCODE_AUTH_MODE=local` is the default for `npm run dev`. The server auto-authenticates the local owner so the UI opens immediately. Register and login still work for testing. `required` is the Docker default. Passwords use `crypto.scrypt` with a per-user salt. Web clients get an HTTP-only session cookie. Desktop clients connecting to a remote control plane can mint a Bearer token from `/api/auth/tokens`.

## 12. Still later

- Executing `checks.required` from a chat mention.
- Organization scoping and a hosted multi-tenant deployment.
