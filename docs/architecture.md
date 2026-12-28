# Viocode v1 architecture

Viocode v1 is a self-hosted TypeScript system. A single Node process serves the HTTP API, the WebSocket fanout, and the built web client. SQLite is the default database. Postgres is a schema twin, not a second product.

The scaffold in this repository implements the model, the evaluator, the adapter boundaries, the API, and the UI shell. A few execution steps are deliberately unwired so a chat mention cannot shell out to `npm test` or rewrite the host checkout. Those steps are named below as the factory runner's next hook, with the pure planning code already tested.

## 1. The Room primitive

A room is the only conversation. `rooms.kind` is one of:

| Kind | Where it comes from | On the board |
| --- | --- | --- |
| `card` | Created with a Kanban card, or promoted from a standalone room | Yes, through `cards.room_id` |
| `channel` | Created from the Rooms list | No |
| `dm` | Created from the Direct list | No |

All three store messages in `messages` and stream over the same socket, `GET /ws?roomId=`. The client does not have a second chat stack for agents. An agent is an author with `author_type = agent`.

`cards.room_id` points at the card room. `rooms.card_id` points back. The card row is inserted first so the room's foreign key is valid. The card's `room_id` is not a foreign key, which avoids a cycle at insert time. The application writes both ids in one transaction.

### Shared timeline

A message has an author type (`human`, `agent`, or `system`), a display name, a body, and the parsed mentions. Ordering is `created_at` ascending. The local self-hosted user is a single participant, `local` / "You". Sign-in and membership are a later milestone. The column is already a JSON list of participant ids so a room can name more than one person without a migration of the message table.

### Mentions

`parseMentions` finds `@handles` that are not part of an email address. The character before `@` must be the start of the text or a non-letter. `ada@viocode.dev` produces no mention. `(@codex)` does.

Routing:

| Handle | Adapter id |
| --- | --- |
| `@agent` | The configured default, which is `mock` |
| `@mock` | `mock` |
| `@claude`, `@claude-code` | `claude-code` |
| `@codex` | `codex` |
| `@opencode` | `opencode` |
| anything else | Human mention, stored, not dispatched |

`routeAgentMentions` dedupes adapter ids. `@mock @mock` starts one run.

### Live streaming

The browser opens one WebSocket per open room.

Frames:

```json
{ "type": "ready", "roomId": "rom_..." }
{ "type": "message", "message": { } }
{ "type": "agent", "runId": "run_...", "adapterId": "mock", "event": { "type": "token", "text": "..." } }
{ "type": "agent", "runId": "run_...", "adapterId": "mock", "event": { "type": "done", "status": "awaiting_approval" } }
```

Posting a message is HTTP, so a refresh can replay history without the socket. The socket is the live fanout. The hub is in-process. One Node server is the v1 deployment. A later hosted fleet would replace the hub with a shared bus. The frame shape can stay.

Sequence for `@mock draft a fix`:

1. `POST /api/rooms/:id/messages` stores the human message and publishes it.
2. The router resolves `mock`.
3. The runner inserts `agent_runs` with status `running`.
4. The adapter emits `token` events. The hub forwards each one.
5. The runner evaluates the adapter's plan against the loaded policy and inserts `guardrail_events`.
6. The runner stores the assistant body and a system summary, then emits `done` with the final status.

Final status:

| Condition | Status |
| --- | --- |
| Adapter failed or was cancelled | `failed` or `cancelled` |
| A path was denied, or a budget broke | `failed` |
| The plan's action is an approval gate | `awaiting_approval` |
| Otherwise | `succeeded` |

### Turn into card

`POST /api/rooms/:id/promote` is the one-click promotion.

- Allowed for `channel` and `dm`.
- Rejected with 409 when the room is already a card.
- Inserts a card that points at the existing room.
- Sets the room's kind to `card` and stores `card_id`.
- Leaves every message in place.

The new card receives a branch name and a worktree path from `planWorktree`. It starts in Backlog unless the request names another status.

## 2. AgentAdapter

```ts
interface AgentAdapter {
  id: string;
  label: string;
  available(): Promise<boolean>;
  run(input: AgentRunInput, sink: AgentEventSink): Promise<AgentRunResult>;
}
```

The registry is a map from adapter id to adapter. The server constructs it at boot:

| Id | Implementation |
| --- | --- |
| `mock` | In-process adapter. Streams a deterministic reply and returns a plan the guardrail evaluator can score. |
| `claude-code` | Spawns `claude` with args `["-p", prompt]`. |
| `codex` | Spawns `codex` with args `["exec", prompt]`. |
| `opencode` | Spawns `opencode` with args `["run", prompt]`. |

CLI adapters use `spawn` with an argument array. They do not invoke a shell. The prompt is one argv entry. If the binary is not on `PATH`, `run` returns `failed` and the room shows which command was missing. That is the stub: the process boundary is real, the vendor CLI is not bundled, and a missing tool cannot be mistaken for a successful edit.

`available()` is a PATH check. `GET /api/agents` reports it so the UI can tell a local mock from a CLI that is not installed.

An adapter may return an `AgentPlan`: paths it intends to touch, the guarded action it wants (`commit`, `push`, `open_pull_request`, `merge`), and the step, time, and token usage. The mock plan always includes `src/app.ts` and `.env`, and asks to open a pull request. Against the example policy that yields an allow, a deny, and a hold. Real CLI adapters can return a plan later. Until they do, a CLI failure is only a transcript, not a factory decision.

The runner passes `cwd` through to the CLI. v1 sets that to the card worktree once materialization is on. The scaffold leaves `cwd` unset unless a caller provides it, so a chat mention does not write the host checkout.

## 3. Guarded software factory

### Worktree per card

`planWorktree(cardId, title)` returns:

- `branchName`: `viocode/<slug>-<last 6 of card id>`
- `worktreePath`: `.viocode/worktrees/<card id>`, relative to the target repository

Both values are stored on the card at creation. They are a plan, not a side effect.

`addGitWorktree(repoRoot, branchName, absolutePath)` runs `git worktree add -b <branch> <path>` with `execFile`. `removeGitWorktree` runs `git worktree remove --force`. Tests cover this against a temporary repository.

The server does not call `addGitWorktree` unless `VIOCODE_MATERIALIZE_WORKTREES=1`. Default off, so creating a card in the demo cannot dirty a checkout. When the flag is on, the target is `VIOCODE_REPO_ROOT` or the Viocode repo itself, and the agent `cwd` for that card should be the new worktree. The flag is the switch. The function is the implementation.

### guardrails.yaml

The loader reads `guardrails.yaml` from the repo root and falls back to `guardrails.example.yaml`. Zod parses it. `version` must be `1`.

```yaml
version: 1
paths:
  allow: ["src/**", "packages/**"]
  deny: [".env", ".env.*", "**/*.pem", "secrets/**"]
checks:
  required:
    - name: typecheck
      command: "npm run typecheck"
budgets:
  maxSteps: 40
  maxMinutes: 30
  maxTokens: 200000
gates:
  requireHumanApproval: ["push", "open_pull_request"]
```

### Path evaluation

Order is fixed:

1. Normalize the path. Backslashes become slashes. `.` segments drop. `..` pops a segment. Empty paths, absolute paths, drive prefixes, null bytes, and `..` that escapes the root are denied before any glob runs.
2. If any denylist glob matches, deny. Deny wins over allow.
3. If the allowlist is empty, allow.
4. If the allowlist is non-empty, the path must match at least one entry. Otherwise deny.

Globs are segment based. `*` and `?` stay inside one path segment. `**` matches zero or more segments. `docs/**/*.md` matches `docs/guide/setup.md`. `**/*.pem` matches `keys/a.pem` and `a.pem`.

This evaluator constrains the factory's planned edits. It is not an operating-system sandbox. A CLI agent still runs as the user who started Viocode. Path policy is a product gate, not a substitute for a container when you point an untrusted tool at a machine.

### Budgets

`evaluateBudget` compares usage with `maxSteps`, `maxMinutes` (converted to milliseconds), and `maxTokens`. A value equal to the max is allowed. One past the max is a breach. Any breach blocks the run.

### Required checks

`planChecks` lists each required command as `pending`. The runner records a `check_required` guardrail event with decision `hold` and the command text.

`runProcessCheck` splits a command on whitespace, honoring simple quotes, and runs it with `execFile` (no shell). It is not called from the chat path. A mention must not start `npm test`. The factory hook that runs checks is: after a worktree exists, before a push or a pull request is offered, run each pending check in that worktree and store `check_passed` or `check_failed`. The scaffold ships the planner and the process helper. It does not wire the helper to chat.

### Approval gates

`requiresApproval(policy, action)` is true when the action is listed. The example policy lists `push` and `open_pull_request`. `commit` is allowed without a hold. A hold sets the run to `awaiting_approval` unless a deny or a budget failure already failed it. The product does not push or open a pull request in v1. The status is the gate the later factory must respect.

### Guardrail events

Each decision is a row in `guardrail_events`:

| kind | decision | subject |
| --- | --- | --- |
| `path_allowed` or `path_denied` | `allow` or `deny` | the normalized path |
| `budget` | `allow` or `deny` | `budget` |
| `approval_required` | `hold` | the action |
| `check_required` | `hold` | the check name |

The review panel reads these by card id. The system message in the room is `summarizeEvaluation`, so the transcript and the table agree.

## 4. Review-first diffs and GitProvider

The card room is a split view: timeline on one side, diff and guardrails on the other. `GET /api/cards/:id/review` returns a `ReviewPayload`.

```ts
interface GitProvider {
  id: "github" | "bitbucket-cloud" | "bitbucket-server";
  getPullRequest(number: number): Promise<PullRequestSummary>;
  getDiff(number: number): Promise<ReviewFile[]>;
  createPullRequest(input: CreatePullRequestInput): Promise<PullRequestSummary>;
}
```

Constructors take the repo coordinates and a token. They throw `AdapterConfigError` when a required field is blank. `fetch` is injectable so tests can assert the URL and the `Authorization` header without a network call.

| Provider | Pull request URL |
| --- | --- |
| GitHub | `https://api.github.com/repos/{owner}/{repo}/pulls/{number}` |
| Bitbucket Cloud | `https://api.bitbucket.org/2.0/repositories/{workspace}/{repo}/pullrequests/{number}` |
| Bitbucket Server | `{base}/rest/api/1.0/projects/{key}/repos/{repo}/pull-requests/{number}` |

GitHub file payloads include a unified `patch`. Bitbucket Cloud returns a raw diff. Bitbucket Server returns a JSON diff document. `parseUnifiedDiff` and `parseBitbucketServerDiff` both produce `ReviewFile` hunks (`context`, `add`, `del`) so the UI has one renderer.

Auth:

- GitHub: `Authorization: Bearer <token>`, plus the vnd.github accept header.
- Bitbucket Cloud: Bearer token, or Basic when a username is set.
- Bitbucket Server: Bearer token.

The review route builds a provider only when the project `gitProvider` matches and the corresponding environment variables are present. If the card also has `pullRequestNumber`, the route loads the live diff. Any failure falls back to a local preview and explains why in `note`. With no credentials, `source` is `preview` and the note says the provider is not configured. The UI must not present that preview as a GitHub or Bitbucket response. The `source` field is what the panel prints.

`createPullRequest` is implemented on each provider and covered by the same request builder. The server does not call it. Opening a pull request is an approval-gated factory action, not a button that fires on card creation.

## 5. Native Kanban and IssueTrackerAdapter

Columns are a fixed enum, not a user-defined workflow:

| Status | Label |
| --- | --- |
| `backlog` | Backlog |
| `in_progress` | In Progress |
| `review` | Review |
| `done` | Done |

`GET /api/projects/:id/board` groups cards into those columns. Creating a card creates its room in the same transaction. Patching `status` moves the card. The UI uses a status select on the card. Drag and drop is not part of v1.

```ts
interface IssueTrackerAdapter {
  id: "native" | "jira";
  list(): Promise<TrackedIssue[]>;
  upsert(issue: TrackedIssue): Promise<TrackedIssue>;
  pull(): Promise<SyncReport>;
  push(issue: TrackedIssue): Promise<SyncReport>;
}
```

`NativeIssueTracker` reads and writes cards. It is the default. `pull` on a native project returns a report with `skipped` set to the card count and does not call out.

`JiraIssueTracker` talks to Jira REST v3. Search is `POST {base}/rest/api/3/search`. Auth is Basic with the email and API token. Status names map as follows. Unknown names become `null` and the caller should skip them rather than invent a column.

| Jira status | Card status |
| --- | --- |
| To Do, Backlog, Open | `backlog` |
| In Progress | `in_progress` |
| In Review, Review, Code Review | `review` |
| Done, Closed, Resolved | `done` |

The reverse map uses To Do, In Progress, In Review, and Done.

`POST /api/projects/:id/sync` runs the native pull when the project tracker is `native`. When the tracker is `jira` and the four `JIRA_*` variables are missing, the route returns 409 `not_configured`. It does not guess credentials. A full two-way sync (match on `cards.external_key`, create missing issues, push status) is the milestone 4 behavior. The adapter methods `pull`, `push`, and `upsert` are the boundary that sync will call. v1 wires the native side and the Jira client, and refuses a half-configured Jira project.

The board remains useful with Jira unset. That is a product rule, not a temporary gap: Viocode's Kanban is the source of truth, and Jira is a mirror.

## 6. Data

Drizzle defines both schemas.

SQLite (`packages/db/src/schema.ts`) is what `openDatabase` migrates and queries. The bootstrap SQL in `migrate.ts` matches that schema. `better-sqlite3` is the driver. The file is `viocode.sqlite` under `VIOCODE_DATA_DIR`, or `:memory:` in tests. Foreign keys are on. File databases use WAL.

Postgres (`packages/db/src/schema.postgres.ts`) uses the same table names, column names, and nullability. Differences that are dialect, not model:

| Concern | SQLite | Postgres |
| --- | --- | --- |
| Timestamps | integer milliseconds | `timestamptz` |
| `participant_ids`, `mentions` | text JSON | `jsonb` |
| Tenant | `projects.organization_id` nullable | same column, populated per organization |

The application reads JSON text into arrays before it leaves the store, so the API shape does not depend on the driver. A hosted multi-tenant deployment should scope every query by `organization_id` through the project. Card, room, message, run, and guardrail rows already belong to a project, so they do not each need a tenant column.

Tables:

- `projects`: name, slug, optional repo root, git provider, issue tracker, `organization_id`.
- `cards`: status, body, branch, worktree path, optional external key, optional pull request url and number.
- `rooms`: kind, title, optional card id, participant ids.
- `messages`: author, body, mentions, optional agent run id.
- `agent_runs`: adapter, status, prompt, output, step count, token count, start and finish.
- `guardrail_events`: kind, decision, subject, detail, optional card id.

Ids are prefixed (`prj_`, `crd_`, `rom_`, `msg_`, `run_`, `evt_`) plus 16 hex characters. They are text primary keys in both dialects, so neither schema depends on a database-specific uuid type.

There is no hosted tenancy, no row-level security, and no auth middleware in v1. Leaving `organization_id` null is the self-hosted contract.

## 7. HTTP surface

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/api/health` | Liveness |
| GET | `/api/agents` | Registry, including PATH availability |
| GET, POST | `/api/projects` | List, create |
| GET | `/api/projects/:id` | One project |
| GET | `/api/projects/:id/board` | Columns |
| GET | `/api/projects/:id/issues` | Native tracker list |
| POST | `/api/projects/:id/sync` | Native pull, or 409 when Jira is selected and unset |
| POST | `/api/cards` | Create card and card room |
| GET, PATCH | `/api/cards/:id` | Read, update title, body, status, external key, pull request fields |
| GET | `/api/cards/:id/review` | Diff plus guardrail policy and events |
| GET, POST | `/api/rooms` | List by project and kind, create channel or DM |
| GET | `/api/rooms/:id` | One room |
| POST | `/api/rooms/:id/promote` | Turn into card |
| GET, POST | `/api/rooms/:id/messages` | History, post, maybe start runs |
| GET | `/ws?roomId=` | Live frames |

Errors are `{ error: { code, message } }` with 400, 404, 409, or 500. Request bodies are Zod schemas from `packages/core`.

In production the same process serves `apps/web/dist`. In development Vite proxies `/api` and `/ws` to port 8787.

## 8. UI shell

The web client is a dark, single-page shell with no client-side router.

- The sidebar switches Board, standalone channels, and DMs.
- The board has the four columns and a create field. A card opens its room.
- The card room is the split view: chat, plus Diff and Guardrails.
- A channel or DM has the same chat and a "Turn into card" action.
- The composer sends on Enter. Shift+Enter inserts a newline.
- `@mock` tokens arrive on the socket and then settle into stored messages.

The client imports types from `@viocode/core` and does not bundle the Node-only evaluator. Provider calls stay on the server.

## 9. Explicitly not in this scaffold

- Executing `checks.required` from a chat mention.
- Creating a worktree unless `VIOCODE_MATERIALIZE_WORKTREES=1`.
- Pushing branches or opening pull requests. The providers can build the request. The runner must see `awaiting_approval` cleared by a person first. That clearance API is not built yet.
- Two-way Jira reconciliation beyond the adapter and the not-configured response.
- Accounts, sessions, and organization scoping.
- A hosted multi-tenant deployment. The schema is ready for it. This repository stays self-hosted.

Those are the milestone boundaries in the README, not missing tables or a second chat model.
