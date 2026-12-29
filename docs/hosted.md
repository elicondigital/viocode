# Hosted deployment

This guide runs a public multi-tenant Viocode instance on one Linux VPS with Docker Compose. The marketing site at `https://viocode.dev` can link to the app. The app itself lives at `https://app.viocode.dev`.

Hosted mode is opt-in. `npm run dev` and `make up` keep the existing local and self-hosted behavior.

## What hosted mode changes

Set `VIOCODE_HOSTED=1` to enable hosted mode. The production Compose file already does this.

- Login is required.
- CLI agents run only on a runner connected by the same signed-in user. If none is connected, the room gets a clear message.
- The control plane does not run git, worktrees, or CLI tools on the server, and it does not read user-supplied server paths.
- Global server credentials such as `GITHUB_TOKEN`, `BITBUCKET_*`, `JIRA_*`, and similar fallbacks are ignored. Each workspace stores its own keys.
- Outbound integration URLs must be https and must not resolve to private or local addresses.
- Session cookies are `Secure` behind HTTPS. The app trusts `X-Forwarded-*` from the reverse proxy.
- Public sign-up stays open unless `VIOCODE_ALLOW_SIGNUP=0`.

Stable entry points for the marketing site:

- Sign in: `https://app.viocode.dev/login`
- Sign up: `https://app.viocode.dev/signup`

`/signin` and `/register` also work.

## Minimum server

A small VPS is enough for an early free hosted instance:

- 2 vCPU
- 4 GB RAM
- 40 GB disk
- Docker Engine and Docker Compose plugin
- DNS for `app.viocode.dev` pointed at the server, including through Cloudflare if you use it

Postgres, Qdrant, and the Node process share that machine. Keep at least 1 GB RAM free after the stack starts.

## Secrets

Copy `.env.production.example` to `.env.production` and generate secrets:

```bash
openssl rand -hex 32
openssl rand -hex 32
```

Use one value for `VIOCODE_SECRET_KEY` and one for `POSTGRES_PASSWORD`. Do not use the local Compose defaults.

## Deploy behind an existing reverse proxy

Use this path when the server already has nginx, Caddy, or another proxy on ports 80 and 443.

1. Clone the repository and create `.env.production`.
2. Start the stack. The app binds to localhost only:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production up --build -d
```

3. Point the existing proxy at `127.0.0.1:8787`. Example configs:

- nginx: [`deploy/nginx.example.conf`](../deploy/nginx.example.conf)
- Caddy: [`deploy/Caddyfile.external.example`](../deploy/Caddyfile.external.example)

The proxy must forward WebSocket upgrades for `/ws` and `/ws/runner`, and it must send `Host`, `X-Forwarded-For`, and `X-Forwarded-Proto`. Keep proxy idle timeouts above the 25 second room-socket keepalive. Cloudflare Tunnel and the example nginx config already allow long-lived sockets.

If port 8787 is already taken, set `VIOCODE_PUBLISH_PORT` in `.env.production` and update the proxy target.

4. Open `https://app.viocode.dev/signup` and create the first account.

Cloudflare DNS can stay proxied. Enable WebSockets on the Cloudflare zone. Use Full or Full (strict) TLS between Cloudflare and the origin proxy.

## Deploy with the bundled reverse proxy

Use this path only when nothing else needs ports 80 and 443.

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production --profile bundled-proxy up --build -d
```

Caddy obtains certificates for `VIOCODE_PUBLIC_HOST` and proxies to the app, including WebSockets.

The app still publishes `127.0.0.1:${VIOCODE_PUBLISH_PORT}` so you can debug locally on the VPS.

## Compose names

The production stack uses Compose project name `viocode-hosted` and these volumes:

- `viocode-hosted-pg`
- `viocode-hosted-qdrant`
- `viocode-hosted-data`
- `viocode-hosted-caddy-data`
- `viocode-hosted-caddy-config`

Those names stay distinct from the local `make up` stack.

Postgres 5432 and Qdrant 6333 are not published on the host.

## Close public sign-up

Set `VIOCODE_ALLOW_SIGNUP=0` in `.env.production` and recreate the app container. Existing users can still sign in. Workspace invite codes still work for people who already have an account.

## Backup and restore

```bash
scripts/prod-backup.sh
scripts/prod-restore.sh backups/20261229T120000Z
```

The backup writes a Postgres dump plus archives of the Qdrant and upload volumes. Restore stops the app, replaces those stores, and starts the app again.

Keep copies off the VPS.

## Upgrade

```bash
scripts/prod-upgrade.sh
```

That script takes a backup, fast-forwards the git checkout, rebuilds the images, and starts the stack. Schema migrations run automatically on server start and are ordered so existing Postgres volumes keep working.

If you use the bundled proxy profile, start with:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production --profile bundled-proxy up --build -d
```

## Runner connect command

After sign-in, Personal settings shows an install command like:

```bash
curl -fsSL https://app.viocode.dev/runner/install.sh | sh -s -- --server https://app.viocode.dev --token <token> --allow ~/Projects
```

The runner uses `wss://` when the server URL is `https://`. After install, the permission maximum defaults to `workspace`. View or change it with `~/.local/bin/viocode-runner permissions`. If this machine still has a runner from before the permission controls, rerun the install command.

## Remaining operational notes

- Hosted push and pull request creation still does not run git on the control plane. After a person approves on the card, the approving user's connected runner commits leftover worktree changes, pushes the card branch, and the control plane opens or updates the pull request.
- Rate limits are in memory on the single app process. That matches the single VPS layout.
- Keep the VPS firewall closed except for 22 and the proxy ports, or only 22 if another host terminates TLS.
