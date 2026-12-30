# Viocode architecture

Viocode is a pure web control plane plus a lightweight local CLI runner. You can self-host everything, open the UI from a desktop or mobile browser, and later connect runners to a hosted control plane.

1. **Web control plane (`apps/server`, `apps/web`).** Stores provider settings, agent profiles, rooms, kanban boards, diffs, review comments, and semantic memories. Zero-config dev uses SQLite plus an in-database vector fallback. The Docker stack uses Postgres and Qdrant. The open-source project site is [https://viocode.elicon.io](https://viocode.elicon.io).
2. **Local CLI runner (`packages/runner`).** `viocode-runner` runs on the user's computer. It detects `claude`, `codex`, `opencode`, and `git`, opens an outbound WebSocket to `/ws/runner`, creates isolated worktrees, and spawns the user's own local subscriptions. Subscription tokens stay on that machine. The future paid and enterprise hosted version is planned for [https://viocode.dev](https://viocode.dev).

A single Node process still serves the HTTP API, the WebSocket fanout, and (in production) the built web client. There is no Electron shell and no inbound port forwarding for the runner.

## 1. The Room primitive

A room is the only conversation. `rooms.kind` is one of:

| Kind | Where it comes from | On the board |
| --- | --- | --- |
| `card` | Created with a Kanban card, or promoted from a standalone room | Yes, through `cards.room_id` |
| `channel` | Created from the Rooms list | No |
| `dm` | Created from the Direct Messages picker | No |

Cards and channels belong to a project. A DM belongs to an organization, has no `project_id`, and is visible only to its participants. Agent DMs store the human user and the agent. Teammate DMs store the two user ids. Picking someone you already have a DM with reopens that room. The UI shows the other participant's name and avatar.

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

The runner passes the profile instructions, retrieved memories, decrypted per-agent env vars, and a bounded transcript of the current room into the adapter or the connected local runner. Earlier messages identify each author, keep chronological order, and stay separate from the current triggering message. Thread replies also include the parent and nearby room context. History is loaded only from the current room. Mentions and card or memory directives in earlier messages are neutralized so they cannot retrigger handoffs or side effects.

In an agent DM, the server routes every human message to that DM's agent. Mentions of other agents are ignored, and agent replies do not start handoff hops. In a teammate DM, the server does not start agent runs.

DM privacy is enforced on the server for room reads, message fetch and send, reactions, threads, saved messages, uploads, active runs, search lists, and WebSocket subscribe. Non-participants, including organization admins, get no DM content.

`[[MEMORY:...]]` and `[[CARD:...]]` actions are disabled in DMs. Agent runs in a DM also skip the automatic run memory write. That keeps private conversation text out of shared organization memory, project memory, and boards. Existing agent and collective memories that did not come from a DM can still be read as context.

### Live streaming

The browser opens one WebSocket per open room, including card rooms. Frames stay `{ type: "ready" | "message" | "agent" | "reaction" | "card" | "ping", ... }`. Posting a message is HTTP. The socket is the live fanout.

The server sends WebSocket ping frames and `{ type: "ping" }` about every 25 seconds, and it drops sockets that stop answering. The browser reconnects with backoff, retries immediately when the tab becomes visible or the network returns, and stops when the room is gone or access is denied. While the socket is down the room shows Reconnecting. After a reconnect the client reloads messages and current agent runs, merging by id so nothing is duplicated.

A room shows each running or queued agent with its name and elapsed time. That state is loaded from `GET /api/rooms/:roomId/agent-runs` after a reload or reconnect, and it clears when the run finishes or fails. Runs left `running` or `queued` after a server restart are marked failed. If a runner disconnects or stops responding, in-flight jobs fail instead of staying open.

The same agent does not run twice in parallel in one room. A follow-up mention is stored as `queued` and starts after the current run, with the updated room history.

When the installed Claude CLI supports it, Viocode runs `claude` with `--output-format stream-json --verbose` and shows the current tool or step. The posted reply is still the final result text. Secret redaction still runs on CLI stdout and stderr. Older runners keep the previous plain `-p` output until they are reinstalled.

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
| `cli-claude` | Spawns `claude` with `-p` plus per-job permission flags. When the CLI supports it, Viocode also passes `--output-format stream-json --verbose` so the room can show the current tool. Chat uses `dontAsk` and a read-only command allowlist. Default card work uses auto mode without pre-approving all of Bash when the `--permission-mode` choices include `auto`. If the CLI reports at startup that auto is unavailable, the job retries with `dontAsk` and unrestricted tools. Card work does not block reads or writes outside the working directory. The stricter local `workspace` level still uses `acceptEdits` and an allowlist. Hooks and user settings stay loaded. Optional flags are omitted when the installed CLI does not support them. `--disallowedTools` also denies detached-session commands such as `hc`, `tmux`, and nested `claude` launches. |
| `cli-codex` | Spawns `codex` with approval never when supported, then `exec --sandbox ...`. Chat uses `read-only`, except a scratch-directory chat with a Git token uses `workspace-write` plus network so the GitHub helper can run. Default card work uses `danger-full-access` so Docker and ordinary project commands work. The stricter local `workspace` level still uses `workspace-write` with network. Session-boundary enforcement for Codex is the job prompt plus `PATH` shims for blocked session tools that already exist on the base `PATH`. Nested `codex` launches rely on the prompt, because Viocode does not rewrite the user's Codex rules and does not shim the CLI itself. |
| `cli-opencode` | Spawns `opencode run` and sets job-scoped `OPENCODE_PERMISSION`. Chat denies edits and allows read-only shell. Default card work uses `--auto`. The stricter local `workspace` level still uses an allowlist of development commands. The same job permission JSON denies blocked session commands. |
| `api-claude` | Anthropic Messages API streaming. |
| `api-openai`, `api-codex` | OpenAI Chat Completions streaming, with Responses as a fallback. |

CLI adapters use `spawn` with an argument array. Per-agent env vars are merged into that subprocess environment only after Viocode drops escalating keys such as `PATH`, `NODE_OPTIONS`, and CLI config variables. Git host tokens stay in the job environment for the helpers and credential helper. Agent jobs disable `git push` on `origin` for that process. The local runner permission maximum defaults to `full`. Users who never chose a level, including installs that persisted the old `workspace` default, get this new default. The runner caps chat jobs at `read` even if the server asks for more. Card jobs use the local maximum. The stricter `workspace` level stays available locally. The server may still request `read` for a card and cannot raise a job above the local maximum. Jobs are told to keep work inside Viocode. Default blocked commands are `hc`, `herdr`, `tmux`, `screen`, and nested `claude`, `codex`, or `opencode` launches. A runner owner can add more names with `viocode-runner block add`. At `full` this remains a guardrail, not a sandbox.

When a local CLI agent is invoked and a matching connected runner is online, the control plane dispatches `runner:execute` over `/ws/runner` and streams `runner:chunk` frames into the room. When no runner is connected, `npm run dev` keeps the in-process local execution fallback. Reinstall the runner to pick up Claude stream-json progress. Chat reconnect, keepalives, and run queuing work without a runner reinstall.

`GET /api/providers/detect` reports which CLI binaries are on `PATH` or on a connected runner. API keys live in `provider_configs`, encrypted with AES-256-GCM. The key is derived from `VIOCODE_SECRET_KEY`. A development fallback exists and the settings API returns a warning to admins when it is in use. Responses never include the raw secret. Members do not receive secret previews.

## 3. Local runner protocol

`viocode-runner connect --server <url> [--token <bearer>] [--allow <folder>] [--name <label>]` opens `/ws/runner`. The same command can read `--config-dir`, which loads `config.json` and an owner-only `token` file written by the installer.

Personal settings shows a copyable install command:

```bash
curl -fsSL <control-plane>/runner/install.sh | sh -s -- --server <url> --token <bearer> --allow ~/Projects
```

The control plane serves `GET /runner/install.sh`, `GET /runner/uninstall.sh`, `GET /runner/bundle.tgz`, and `GET /runner/manifest.json` without authentication. Those files contain no secrets or tenant data. The installer writes the runner to `~/.local/share/viocode-runner`, config to `~/.config/viocode-runner`, a wrapper at `~/.local/bin/viocode-runner`, a local `uninstall.sh`, and a per-user launchd or systemd service. Uninstall is `curl -fsSL <control-plane>/runner/uninstall.sh | sh`, or `sh ~/.local/share/viocode-runner/uninstall.sh` when the control plane is offline. Both leave repositories and worktrees in place. Add an allowed folder with `~/.local/bin/viocode-runner allow /path/to/folder`. View or change the permission maximum with `~/.local/bin/viocode-runner permissions`. The installed runner updates itself when the published `viocode-runner.mjs` hash differs from the installed file. It checks on connect and about every 30 minutes, waits until idle, verifies the checksum, swaps atomically, and rolls back if the new process fails to start. A failed build is remembered so it is not reinstalled in a loop. `viocode-runner update` does the same on demand and restarts the background service. `viocode-runner update --disable` turns automatic updates off. Runners older than protocol 5 cannot self-update. The room, runner card, and Personal settings tell the user to rerun the install command once.

Auth uses the same Bearer token or session rules as the rest of the API. `VIOCODE_AUTH_MODE=local` accepts a runner without a token. `required` rejects a missing or invalid token.

After connect, the runner sends:

```json
{ "type": "runner:hello", "runnerId": "rnr_...", "name": "laptop", "hostname": "laptop", "clis": { "claude": true, "codex": false, "opencode": true, "git": true }, "repos": ["/home/you/Projects/app"], "protocolVersion": 5, "allowedFolders": ["/home/you/Projects"], "permissionLevel": "full", "version": "0.4.0", "autoUpdate": true }
```

The runner heartbeats, answers `runner:ping`, and reconnects with exponential backoff. The control plane tracks sessions in `RunnerRegistry` and lists them at `GET /api/runners`.

Job frames:

| Direction | Type | Purpose |
| --- | --- | --- |
| server to runner | `runner:execute` | Start a CLI or mock job with prompt, instructions, memories, env, repo, and card worktree |
| runner to server | `runner:chunk` | Stream stdout or stderr |
| runner to server | `runner:complete` | Final output, `git status`, `git diff`, and path guardrail evaluation |
| runner to server | `runner:error` | Job failed before completion |
| server to runner | `runner:diff` | Fetch a fresh worktree diff for the review panel |
| server to runner | `runner:push` | After a person approves, commit leftover worktree changes and push the card branch |
| runner to server | `runner:push-result` | Push result, head SHA, and a redacted error when the push is refused |

On execute, the runner creates or reuses `.viocode/worktrees/<card id>` on branch `viocode/card-<id>` when a folder is configured.

Each user stores their own local folder for a project in `user_project_paths`, and an optional room folder in `user_room_paths`. The runner enforces a local allowlist and never falls back to another repository or to the home directory. A job with no folder uses a scratch directory under the runner data dir. Card work with no folder fails with a message in the room. Agent DMs are not tied to a project, so they use the DM room folder when one is set and otherwise use that scratch directory. Hosted mode still runs CLI jobs only on the requesting user's runner. Guardrails and budgets still apply when a DM has no project. `POST /api/runners/inspect-path` asks the connected runner to validate a folder before it is saved.

| server to runner | `runner:inspect` | Validate a folder or list allowed folders and discovered repos |
| runner to server | `runner:inspect-result` | Inspection result, allowlist, and discovered repos |

## 4. Custom agent profiles

`agents` stores name, unique handle, provider, model, and instructions. `agent_env_vars` stores encrypted values such as `BITBUCKET_TOKEN`. The Agents view is the CRUD UI. Room mentions resolve against these profiles and fall back to built-in adapters.

## 5. Semantic memory

`agent_memories` stores text, tags, metadata, source room or card, an embedding JSON blob, and a `tier`:

| Tier | Meaning |
| --- | --- |
| `consciousness` | Core facts loaded in full on every run for that agent |
| `memory` | Lookup facts retrieved semantically when they match the prompt |
| `collective` | Workspace facts shared by every agent and browsable in Collective Consciousness |

`MemoryStore` embeds with OpenAI, Ollama, or a deterministic hash vector. When `QDRANT_URL` is set, vectors are indexed in Qdrant. Otherwise search is cosine similarity in the database, so `npm run dev` stays offline-friendly.

Before a run, Viocode injects the agent Consciousness, matching lookup memories, matching Collective Consciousness, the project roster, and memory directive instructions. Agents can persist facts with `[[MEMORY:CONSCIOUSNESS]]`, `[[MEMORY:STORE]]`, and `[[MEMORY:COLLECTIVE]]`. After a profiled run, a short lookup memory is also stored. The Agents view has a Memory tab, and Collective Consciousness is a top-level workspace view.

Agent profiles can store an `avatar_url`. `project_agent_roles` assigns a role such as Coder or DevOps on a board. When an agent reply mentions another profile `@handle`, that agent is invoked in the same room and thread, with a maximum of 3 agent-to-agent hops. Those hops stay off in DMs.

## 6. Guarded software factory

### Worktree per card

`planWorktree(cardId)` returns:

- `branchName`: `viocode/card-<id>`
- `worktreePath`: `.viocode/worktrees/<card id>`

`WorktreeManager` creates the worktree when a project has a git `repoRoot` and materialization is on. A connected runner does the same on the user's machine. The agent runs with `cwd` set to that worktree. Guardrails then evaluate the real `git status` paths. The review panel reads the real `git diff`, from the local worktree or from `runner:diff`.

### guardrails.yaml

The loader reads `guardrails.yaml` from the repo root and falls back to `guardrails.example.yaml`. Path deny wins over allow. Budgets and approval gates still apply. Required checks are recorded as holds. Chat mentions do not run `npm test`.

## 7. Review-first diffs

`GET /api/cards/:id/review` prefers a worktree diff (`source: "worktree"`), then a connected runner diff, then a configured Git provider, then the local preview.

`review_comments` stores inline comments anchored to file and line. `POST /api/cards/:id/comments` saves the comment and posts a linked message into the card room.

GitHub, Bitbucket Cloud, and Bitbucket Server remain behind `GitProvider`. Each project can store provider, base URL, owner or workspace, repo slug, default base branch, and an encrypted token. If those Git settings are empty, Viocode reads owner and repo from the checkout remote. If the executing agent profile has `GITHUB_TOKEN` or `BITBUCKET_TOKEN`, that token is used for the push and pull request. Tokens are never written into git remote URLs on disk.

When `guardrails.yaml` requires approval for `push` or `open_pull_request`, Viocode creates an `approval_requests` row bound to the card branch and the reviewed diff only after the agent marks the work ready. The Review panel always shows the runner or local worktree diff. While any run on the card is queued or running, the panel notes that work is in progress and the server refuses approval and push. After the agent emits `[[CARD:READY]]`, the panel shows Approve Push and Open PR, or Reject. If the run finishes without that signal, the panel offers a quieter Push manually action. Starting new work on the card clears readiness and supersedes a pending approval. Readiness is also cleared after a rejection, and after an approval that opens a pull request. A failed push keeps readiness, and a successful push whose pull request did not open keeps the retry path. The board and card badges show Awaiting PR approval only while that readiness is set. After approval, leftover worktree changes are committed on the card branch. If a runner holds the worktree, that runner pushes. Hosted mode uses the approving user's own runner. Local in-process worktrees still push from the control plane. The push uses the agent `GITHUB_TOKEN` or Bitbucket token, else the board token, through the host-scoped credential helper. If no token is configured, the push falls back to the machine's existing git credentials and the room explains that a token is required to open the pull request. Tokens are never written to remotes, files, or logs. A later approval after more work updates the existing pull request. Sync PR Comments and Status imports remote review comments and check state. Existing pending approvals keep working until new work starts. If the branch was pushed and the pull request did not open, Approve Push and Open PR retries that step.

CLI permission flags deny `git push` and `gh pr create` where the CLI can express that rule. Agent jobs also set `remote.origin.pushurl` to a disabled URL for that process, and the GitHub token stays in the helper instead of the agent shell. That is still not a complete sandbox. A card job with broad access may still find another way to publish a branch if machine credentials and network are available. The enforceable approval gate remains the Viocode Review panel: Viocode pushes and opens the pull request only after a person approves. The approved push path still uses an explicit remote URL, so disabling the agent job push URL does not block that flow. Agents should tell the user to approve the push on the card.

## 8. Data

SQLite is the default. Postgres is the Docker runtime and uses the same table names.

Tables added after the scaffold:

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
- `organizations`, `organization_members`, `board_columns`
- `message_reactions`, `saved_messages`, `message_attachments`
- `project_groups`

Existing tables stay: `projects`, `cards`, `rooms`, `messages`, `agent_runs`, `guardrail_events`. Messages store `parent_message_id` for threaded replies. Cards also store `spec`, `plan`, `pull_request_status`, `external_tracker`, `external_url`, and `last_activity_at`. Rooms store `organization_id` and `last_activity_at`. DM rooms also store `dm_user_id`, `dm_peer_kind`, `dm_peer_id`, and a unique `dm_pair_key`. `project_id` is nullable so a DM can exist without a board. Projects store a nullable `group_id`. A project belongs to at most one group in the same organization. Connected runners are in-memory sessions, not database rows.

Migration `010_project_groups` adds `project_groups` and `projects.group_id`. Existing projects stay ungrouped. Deleting a group clears `group_id` on its projects and does not delete those projects.

Migration `013_last_activity` adds `last_activity_at` on cards and rooms, then backfills it from the latest card or room update, message, or agent run. Card rooms in the sidebar and Rooms view sort by that timestamp. The board loads 20 cards per column by default when the client asks for a page, keeps true column totals, and can search every card.

Migration `008_private_dms` converts a legacy DM only when the participants are reliable: the title matches one agent or teammate, and the human authors identify the owner. Otherwise the room stays in its project as a normal channel and keeps its messages.

Agents can persist card changes with `[[CARD:UPDATE]]` / `[[CARD:CREATE]]` JSON blocks, or a fenced `viocode-card` block. Directives are stripped from chat and replaced with a clickable badge. Updates stay inside the room's workspace and project. Agents mark finished card work with `[[CARD:READY]]` / `[[/CARD]]`. That signal is stripped from chat. Moving a card into a Review column is not treated as ready, because workflows are customizable.

Migration `012_agent_run_identity` adds `agent_runs.handle`, `display_name`, and `parent_message_id`. Migration `014_card_review_ready` adds `cards.review_ready`. Existing cards with a pending approval are marked ready so in-flight reviews keep working.

## 9. HTTP surface

The original board, room, and review routes remain. New routes include:

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/api/projects/:id/board` | Full board when `limit` is omitted. `limit`, `offset`, `status`, `q`, and `limits` page each column, keep true totals, and search every card |
| GET, PATCH | `/api/settings` | Control plane URL and embedding settings |
| GET, PUT | `/api/providers` | Provider configs with masked secrets |
| GET | `/api/providers/detect` | Local CLI availability, including connected runners |
| GET | `/api/runners` | Connected runners: id, name, status, detected CLIs, repo paths, last seen |
| GET, POST | `/api/agent-profiles` | List and create agents |
| GET, PATCH, DELETE | `/api/agent-profiles/:id` | Read, update, delete |
| PUT, DELETE | `/api/agent-profiles/:id/env` | Per-agent env vars |
| GET, POST | `/api/agent-profiles/:id/memories` | List and add memories |
| POST | `/api/agent-profiles/:id/memories/search` | Semantic search |
| GET, POST | `/api/project-groups` | List and create organization project groups |
| PATCH, DELETE | `/api/project-groups/:id` | Rename or delete a group. Delete keeps the projects and ungroups them |
| PATCH | `/api/projects/:id` | Rename a board or change other shared board fields. Any workspace member can rename |
| DELETE | `/api/projects/:id` | Delete a board. Owners and admins only. Removes board rows and cancels running agent runs. Does not touch the repository, worktrees, branches, remotes, or private DMs |
| POST | `/api/projects/:id/attach-repo` | Attach a local git checkout |
| GET, POST | `/api/cards/:id/comments` | Inline review comments |
| POST | `/api/auth/register`, `/login`, `/logout`, `/tokens` | Accounts, cookie sessions, runner Bearer tokens |
| GET | `/api/auth/me` | Current user and auth mode |
| GET, PUT | `/api/projects/:id/git` | Per-project GitHub or Bitbucket settings, token masked |
| GET, PUT | `/api/projects/:id/jira` | Per-project Jira settings, token masked |
| POST | `/api/projects/:id/sync` | Native no-op or Jira pull, push, or bidirectional sync |
| GET | `/api/cards/:id/approval` | Current approval request |
| POST | `/api/cards/:id/approval/approve` | Approve, push, and open or update the pull request |
| POST | `/api/cards/:id/approval/reject` | Reject the pending push |
| POST | `/api/cards/:id/sync-pr` | Import pull request comments and status |
| GET | `/ws/runner` | Outbound runner WebSocket |
| GET | `/api/messages/:id/thread` | Parent message and threaded replies |
| POST | `/api/messages/:id/reactions` | Toggle the current user's emoji reaction |
| POST, DELETE | `/api/messages/:id/save` | Save or unsave a message |
| GET | `/api/saved-messages` | Saved messages for the active organization |
| POST | `/api/uploads` | Upload an image or video for a room |
| GET | `/api/uploads/:id` | Authenticated attachment download with Range support |
| GET | `/api/agent-runs/active` | Agent runs currently `running` or `queued` |
| GET | `/api/rooms/:roomId/agent-runs` | Running or queued agent runs in one room. DM privacy matches the room. |
| GET | `/api/dms` | Direct messages for the current user |
| GET | `/api/dms/candidates` | Agents and teammates the current user can DM |
| POST | `/api/dms` | Open or reopen a DM with one agent or teammate |

## 10. Web UI and Settings

The web client is a browser app. The Board view requests 20 cards per column, ordered by latest activity, and updates a moved or edited card in place on the next refresh without dropping cards the user already loaded. Settings is split into three areas.

- Personal settings are available to every signed-in user. They cover profile name and handle, creating or joining an organization, the browser control plane URL, the user's own runners, runner version, CLI detection, and the install, allow-folder, and uninstall commands. The sidebar runner card opens this runner section.
- Organization settings are admin only. They cover members and invites, promote, demote, and remove, shared API keys and provider credentials, embedding settings, and a pointer to agent administration. The server rejects mutating organization endpoints for members and does not return provider secrets or agent env vars to members. Members can still list and use agents. The last owner or admin cannot be removed or demoted. A personal workspace keeps its sole user as admin.
- Board settings open from the board and are labeled with that board's name. They cover the board name, the current user's folder, workflow, GitHub or Bitbucket, Jira, and agent roles. Existing board edit permissions stay in place: any member of the workspace can change shared board settings, including the name, and every member can set their own folder. Owners and admins can delete the board from Board settings or the sidebar project menu. The project menu is available even when the workspace has no groups.

Deep links `#/settings`, `#/settings/personal`, `#/settings/runners`, `#/settings/organization`, and `#/settings/board` open the matching area.

## 11. Jira sync

`JiraIssueTrackerAdapter` supports Jira Cloud REST v3 with email plus API token, and Jira Server or Data Center REST v2 with Bearer PAT or Basic auth. Pull sync upserts cards by `externalKey` and creates the card room once. Repeated syncs do not duplicate cards. Push sync transitions the linked issue through the configured column map when a card moves, and can post a comment.

## 12. Auth

`VIOCODE_AUTH_MODE=local` is the default for `npm run dev`. The server auto-authenticates the local owner so the UI opens immediately. Register and login still work for testing. `required` is the Docker default. Passwords use `crypto.scrypt` with a per-user salt. Web clients get an HTTP-only session cookie. Runners connecting to a remote control plane mint a Bearer token from `/api/auth/tokens` or copy it from Personal settings.

## 13. Still later

- Executing `checks.required` from a chat mention.
- Organization scoping and a hosted multi-tenant deployment on viocode.dev.
