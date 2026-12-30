#!/bin/sh
# Install viocode-runner as a per-user background service.
# Usage:
#   curl -fsSL <control-plane>/runner/install.sh | sh -s -- --server <url> --token <token> [--allow <folder>] [--name <label>]

set -eu

DEFAULT_SERVER=""
AUTH_REJECTED_EXIT=78

usage() {
  cat <<'EOF'
Install viocode-runner as a per-user background service.

Usage:
  curl -fsSL <control-plane>/runner/install.sh | sh -s -- --server <url> [--token <token>] [--allow <folder>] [--name <label>]

Requires Node.js 22 or newer. Does not need a Viocode git checkout or sudo.
Allowed folders default to ~/Projects. Repeat --allow to permit more than one folder.
--repo is accepted only as a legacy alias that adds that folder to the allowlist.
EOF
}

die() {
  printf '%s\n' "$1" >&2
  exit 1
}

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'
}

sh_dq_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/\$/\\$/g' -e 's/`/\\`/g'
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is required to install viocode-runner."
}

expand_user_path() {
  case "$1" in
    "~") printf '%s\n' "$HOME" ;;
    "~/"*) printf '%s\n' "$HOME/${1#"~/"}" ;;
    *) printf '%s\n' "$1" ;;
  esac
}

realpath_of() {
  node -p "require('fs').realpathSync(process.argv[1])" "$1" 2>/dev/null || true
}

stable_node_path() {
  exec_path="$1"
  exec_real="$(realpath_of "$exec_path")"
  for candidate in \
    "$(command -v node 2>/dev/null || true)" \
    /opt/homebrew/bin/node \
    /opt/homebrew/opt/node/bin/node \
    /usr/local/bin/node \
    /usr/local/opt/node/bin/node
  do
    [ -n "$candidate" ] && [ -x "$candidate" ] || continue
    cand_real="$(realpath_of "$candidate")"
    if [ -n "$exec_real" ] && [ "$cand_real" = "$exec_real" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  printf '%s\n' "$exec_path"
}

append_path() {
  dir="$1"
  [ -n "$dir" ] || return 0
  case ":${SERVICE_PATH}:" in
    *":$dir:"*) return 0 ;;
  esac
  if [ -n "$SERVICE_PATH" ]; then
    SERVICE_PATH="$SERVICE_PATH:$dir"
  else
    SERVICE_PATH="$dir"
  fi
}

build_service_path() {
  SERVICE_PATH=""
  saved_path="${PATH:-}"
  # Keep the installing shell's PATH order first.
  while [ -n "$saved_path" ]; do
    dir="${saved_path%%:*}"
    append_path "$dir"
    case "$saved_path" in
      *:*) saved_path="${saved_path#*:}" ;;
      *) saved_path="" ;;
    esac
  done
  append_path "$(dirname "$NODE_BIN")"
  if command -v npm >/dev/null 2>&1; then
    npm_prefix="$(npm prefix -g 2>/dev/null || true)"
    if [ -n "$npm_prefix" ]; then
      append_path "$npm_prefix/bin"
    fi
  fi
  append_path "$HOME/.local/bin"
  append_path "$HOME/bin"
  append_path "$HOME/.opencode/bin"
  append_path "$HOME/.bun/bin"
  append_path "$HOME/.cargo/bin"
  append_path "$HOME/.npm-global/bin"
  append_path "$HOME/.volta/bin"
  append_path "$HOME/.asdf/shims"
  append_path "$HOME/n/bin"
  append_path "$HOME/.local/share/pnpm"
  append_path "$HOME/Library/pnpm"
  append_path /opt/homebrew/bin
  append_path /opt/homebrew/sbin
  append_path /home/linuxbrew/.linuxbrew/bin
  append_path /usr/local/bin
  append_path /usr/bin
  append_path /bin
  append_path /usr/sbin
  append_path /sbin
}

SERVER="${DEFAULT_SERVER}"
TOKEN=""
REPO=""
NAME=""
ALLOW_ARGS=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --help|-h)
      usage
      exit 0
      ;;
    --server)
      [ "$#" -ge 2 ] || die "--server requires a URL."
      SERVER="$2"
      shift 2
      ;;
    --token)
      [ "$#" -ge 2 ] || die "--token requires a value."
      TOKEN="$2"
      shift 2
      ;;
    --repo)
      [ "$#" -ge 2 ] || die "--repo requires a path."
      REPO="$2"
      shift 2
      ;;
    --allow)
      [ "$#" -ge 2 ] || die "--allow requires a folder."
      if [ -n "$ALLOW_ARGS" ]; then
        ALLOW_ARGS="$ALLOW_ARGS
$2"
      else
        ALLOW_ARGS="$2"
      fi
      shift 2
      ;;
    --name)
      [ "$#" -ge 2 ] || die "--name requires a label."
      NAME="$2"
      shift 2
      ;;
    *)
      die "Unknown argument: $1"
      ;;
  esac
done

[ -n "${HOME:-}" ] || die "HOME is not set."
[ -n "$SERVER" ] || die "Pass --server with the Viocode control plane URL from Settings."

case "$SERVER" in
  http://*|https://*|ws://*|wss://*) ;;
  *) die "Server URL must start with http://, https://, ws://, or wss://." ;;
esac

OS="${VIOCODE_RUNNER_OS:-$(uname -s)}"
case "$OS" in
  Darwin|Linux) ;;
  *) die "viocode-runner install supports macOS and Linux." ;;
esac

need_cmd curl
need_cmd tar
if ! command -v node >/dev/null 2>&1; then
  die "Node.js 22 or newer is required. Install Node from https://nodejs.org and retry."
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || true)"
[ -n "$NODE_MAJOR" ] || die "Node.js 22 or newer is required. Install Node from https://nodejs.org and retry."
if [ "$NODE_MAJOR" -lt 22 ]; then
  die "Node.js 22 or newer is required (found $(node -v)). Install a current Node release and retry."
fi
NODE_BIN="$(stable_node_path "$(node -p "process.execPath")")"
[ -x "$NODE_BIN" ] || die "Could not resolve the Node.js executable."
build_service_path

resolve_allow_dir() {
  dir="$(expand_user_path "$1")"
  case "$dir" in
    /*) ;;
    *) dir="$(pwd)/$dir" ;;
  esac
  printf '%s\n' "$dir"
}

if [ -n "$REPO" ]; then
  REPO="$(resolve_allow_dir "$REPO")"
  [ -d "$REPO" ] || die "Legacy --repo path does not exist: $REPO"
  printf '%s\n' "Note: --repo no longer pins the runner to one repository. It was added to the allowed folders."
fi

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
INSTALL_DIR="$DATA_HOME/viocode-runner"
CONFIG_DIR="$CONFIG_HOME/viocode-runner"
if [ "$OS" = "Darwin" ]; then
  LOG_DIR="$HOME/Library/Logs/viocode-runner"
  PLIST="$HOME/Library/LaunchAgents/io.viocode.runner.plist"
else
  STATE_HOME="${XDG_STATE_HOME:-$HOME/.local/state}"
  LOG_DIR="$STATE_HOME/viocode-runner"
  UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  UNIT_FILE="$UNIT_DIR/viocode-runner.service"
fi

ESCAPED_PATH="$(sh_dq_escape "$SERVICE_PATH")"
ESCAPED_NODE="$(sh_dq_escape "$NODE_BIN")"
ESCAPED_INSTALL="$(sh_dq_escape "$INSTALL_DIR")"
ESCAPED_CONFIG="$(sh_dq_escape "$CONFIG_DIR")"

wait_for_launchd_unload() {
  i=0
  while [ "$i" -lt 25 ]; do
    if ! launchctl print "gui/$(id -u)/io.viocode.runner" >/dev/null 2>&1; then
      return 0
    fi
    i=$((i + 1))
    sleep 0.2
  done
}

stop_existing() {
  if [ "${VIOCODE_RUNNER_SKIP_SERVICE:-}" = "1" ]; then
    return 0
  fi
  if [ "$OS" = "Darwin" ]; then
    if command -v launchctl >/dev/null 2>&1; then
      launchctl bootout "gui/$(id -u)/io.viocode.runner" >/dev/null 2>&1 || true
      launchctl unload "$PLIST" >/dev/null 2>&1 || true
      wait_for_launchd_unload
    fi
  else
    if command -v systemctl >/dev/null 2>&1; then
      systemctl --user stop viocode-runner.service >/dev/null 2>&1 || true
    fi
  fi
}

start_service() {
  if [ "${VIOCODE_RUNNER_SKIP_SERVICE:-}" = "1" ]; then
    printf '%s\n' "Skipped starting the background service (VIOCODE_RUNNER_SKIP_SERVICE=1)."
    return 0
  fi
  if [ "$OS" = "Darwin" ]; then
    command -v launchctl >/dev/null 2>&1 || die "launchctl is required to start the runner on macOS."
    launchctl enable "gui/$(id -u)/io.viocode.runner" >/dev/null 2>&1 || true
    i=0
    while [ "$i" -lt 10 ]; do
      if launchctl bootstrap "gui/$(id -u)" "$PLIST"; then
        launchctl kickstart -k "gui/$(id -u)/io.viocode.runner" >/dev/null 2>&1 || true
        return 0
      fi
      i=$((i + 1))
      sleep 1
    done
    die "Could not start the launchd service for viocode-runner. Try: launchctl bootstrap gui/\$(id -u) $PLIST"
  else
    command -v systemctl >/dev/null 2>&1 || die "systemctl is required to start the runner as a user service on Linux."
    systemctl --user daemon-reload
    systemctl --user enable --now viocode-runner.service
  fi
}

TMPDIR_INSTALL="$(mktemp -d "${TMPDIR:-/tmp}/viocode-runner-install.XXXXXX")"
cleanup() {
  rm -rf "$TMPDIR_INSTALL"
}
trap cleanup EXIT

BUNDLE_URL="${SERVER%/}/runner/bundle.tgz"
UNINSTALL_URL="${SERVER%/}/runner/uninstall.sh"
printf '%s\n' "Downloading viocode-runner from $BUNDLE_URL"
curl -fsSL "$BUNDLE_URL" -o "$TMPDIR_INSTALL/bundle.tgz" || die "Could not download the runner bundle from $BUNDLE_URL"
curl -fsSL "$UNINSTALL_URL" -o "$TMPDIR_INSTALL/uninstall.sh" || die "Could not download the runner uninstaller from $UNINSTALL_URL"
tar -tzf "$TMPDIR_INSTALL/bundle.tgz" >/dev/null 2>&1 || die "The runner bundle from $BUNDLE_URL is not a valid archive."
tar -xzf "$TMPDIR_INSTALL/bundle.tgz" -C "$TMPDIR_INSTALL"
[ -f "$TMPDIR_INSTALL/viocode-runner.mjs" ] || die "The runner bundle did not contain viocode-runner.mjs."
[ -s "$TMPDIR_INSTALL/uninstall.sh" ] || die "The runner uninstaller download was empty."

stop_existing

mkdir -p "$INSTALL_DIR" "$CONFIG_DIR" "$LOG_DIR"
chmod 700 "$CONFIG_DIR"
cp "$TMPDIR_INSTALL/viocode-runner.mjs" "$INSTALL_DIR/viocode-runner.mjs"
cp "$TMPDIR_INSTALL/uninstall.sh" "$INSTALL_DIR/uninstall.sh"
if [ -f "$TMPDIR_INSTALL/VERSION" ]; then
  cp "$TMPDIR_INSTALL/VERSION" "$INSTALL_DIR/VERSION"
else
  printf '%s\n' "0.4.0" > "$INSTALL_DIR/VERSION"
fi
chmod 644 "$INSTALL_DIR/viocode-runner.mjs"
chmod 700 "$INSTALL_DIR/uninstall.sh"
rm -f "$INSTALL_DIR/update-pending"

EXISTING_ALLOW=""
EXISTING_PERMISSIONS="full"
EXISTING_PERMISSIONS_CHOSEN="0"
EXISTING_AUTO_UPDATE="true"
EXISTING_BLOCKED="[]"
if [ -f "$CONFIG_DIR/config.json" ]; then
  EXISTING_ALLOW="$(node -e '
    const fs = require("fs");
    try {
      const parsed = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const allow = Array.isArray(parsed.allow) ? parsed.allow.filter((item) => typeof item === "string") : [];
      if (allow.length === 0 && typeof parsed.repo === "string" && parsed.repo.trim()) allow.push(parsed.repo.trim());
      process.stdout.write(allow.join("\n"));
    } catch {}
  ' "$CONFIG_DIR/config.json")"
  EXISTING_PERMISSIONS="$(node -e '
    const fs = require("fs");
    try {
      const parsed = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      if (parsed.permissionsChosen === true && ["read", "workspace", "full"].includes(parsed.permissions)) {
        process.stdout.write(parsed.permissions);
      } else if (parsed.permissions === "read" || parsed.permissions === "full") {
        process.stdout.write(parsed.permissions);
      } else {
        process.stdout.write("full");
      }
    } catch {
      process.stdout.write("full");
    }
  ' "$CONFIG_DIR/config.json")"
  EXISTING_PERMISSIONS_CHOSEN="$(node -e '
    const fs = require("fs");
    try {
      const parsed = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      process.stdout.write(parsed.permissionsChosen === true ? "1" : "0");
    } catch {
      process.stdout.write("0");
    }
  ' "$CONFIG_DIR/config.json")"
  EXISTING_AUTO_UPDATE="$(node -e '
    const fs = require("fs");
    try {
      const parsed = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      process.stdout.write(parsed.autoUpdate === false ? "false" : "true");
    } catch {
      process.stdout.write("true");
    }
  ' "$CONFIG_DIR/config.json")"
  EXISTING_BLOCKED="$(node -e '
    const fs = require("fs");
    try {
      const parsed = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const blocked = Array.isArray(parsed.blockedCommands)
        ? parsed.blockedCommands.filter((item) => typeof item === "string" && item.trim())
        : [];
      process.stdout.write(JSON.stringify(blocked));
    } catch {
      process.stdout.write("[]");
    }
  ' "$CONFIG_DIR/config.json")"
fi

ALLOW_LIST=""
append_allow() {
  candidate="$1"
  required="${2:-1}"
  [ -n "$candidate" ] || return 0
  resolved="$(resolve_allow_dir "$candidate")"
  if [ ! -d "$resolved" ]; then
    if [ "$required" = "1" ]; then
      die "Allowed folder does not exist: $resolved"
    fi
    printf '%s\n' "Allowed folder does not exist yet: $resolved"
    printf '%s\n' "Create it later, or add another folder with ~/.local/bin/viocode-runner allow /path/to/folder"
  fi
  if [ -e "$resolved" ] && [ ! -d "$resolved" ]; then
    die "Allowed folder is not a directory: $resolved"
  fi
  case "
$ALLOW_LIST
" in
    *"
$resolved
"*) return 0 ;;
  esac
  if [ -n "$ALLOW_LIST" ]; then
    ALLOW_LIST="$ALLOW_LIST
$resolved"
  else
    ALLOW_LIST="$resolved"
  fi
}

if [ -n "$EXISTING_ALLOW" ]; then
  OLDIFS="$IFS"
  IFS='
'
  for item in $EXISTING_ALLOW; do
    append_allow "$item" 0
  done
  IFS="$OLDIFS"
fi
if [ -n "$ALLOW_ARGS" ]; then
  OLDIFS="$IFS"
  IFS='
'
  for item in $ALLOW_ARGS; do
    append_allow "$item"
  done
  IFS="$OLDIFS"
fi
if [ -n "$REPO" ]; then
  append_allow "$REPO"
fi
if [ -z "$ALLOW_LIST" ]; then
  append_allow "$HOME/Projects" 0
fi

# Config is owner-only. The token is stored separately from the service definition.
{
  printf '{\n'
  printf '  "server": %s' "$(node -p "JSON.stringify(process.argv[1])" "$SERVER")"
  if [ -n "$NAME" ]; then
    printf ',\n  "name": %s' "$(node -p "JSON.stringify(process.argv[1])" "$NAME")"
  fi
  printf ',\n  "permissions": %s' "$(node -p "JSON.stringify(process.argv[1])" "$EXISTING_PERMISSIONS")"
  if [ "$EXISTING_PERMISSIONS_CHOSEN" = "1" ]; then
    printf ',\n  "permissionsChosen": true'
  fi
  printf ',\n  "autoUpdate": %s' "$EXISTING_AUTO_UPDATE"
  printf ',\n  "allow": ['
  first=1
  OLDIFS="$IFS"
  IFS='
'
  for item in $ALLOW_LIST; do
    if [ "$first" -eq 1 ]; then
      first=0
    else
      printf ','
    fi
    printf '%s' "$(node -p "JSON.stringify(process.argv[1])" "$item")"
  done
  IFS="$OLDIFS"
  printf ']'
  if [ "$EXISTING_BLOCKED" != "[]" ]; then
    printf ',\n  "blockedCommands": %s' "$EXISTING_BLOCKED"
  fi
  printf '\n}\n'
} > "$CONFIG_DIR/config.json"
chmod 600 "$CONFIG_DIR/config.json"

if [ -n "$TOKEN" ]; then
  printf '%s' "$TOKEN" > "$CONFIG_DIR/token"
  chmod 600 "$CONFIG_DIR/token"
else
  rm -f "$CONFIG_DIR/token"
fi

cat > "$INSTALL_DIR/run.sh" <<EOF
#!/bin/sh
set -eu
export PATH="$ESCAPED_PATH"
NODE_BIN="$ESCAPED_NODE"
RUNNER="$ESCAPED_INSTALL/viocode-runner.mjs"
CONFIG_DIR="$ESCAPED_CONFIG"
AUTH_REJECTED_EXIT=$AUTH_REJECTED_EXIT
UPDATE_RESTART_EXIT=75
INSTALL_DIR="$ESCAPED_INSTALL"
child=""

stop_child() {
  if [ -n "\$child" ]; then
    kill "\$child" 2>/dev/null || true
    wait "\$child" 2>/dev/null || true
  fi
  exit 0
}
trap stop_child INT TERM

while true; do
  "\$NODE_BIN" "\$RUNNER" connect --config-dir "\$CONFIG_DIR" &
  child=\$!
  set +e
  wait "\$child"
  code=\$?
  set -e
  child=""
  if [ "\$code" -eq 0 ]; then
    exit 0
  fi
  if [ "\$code" -eq "\$UPDATE_RESTART_EXIT" ]; then
    printf '%s\n' "viocode-runner updated; restarting."
    continue
  fi
  if [ -f "\$INSTALL_DIR/update-pending" ] && [ -f "\$INSTALL_DIR/viocode-runner.mjs.prev" ]; then
    printf '%s\n' "The updated runner failed to start; rolling back."
    "\$NODE_BIN" -e 'const fs=require("fs"); const crypto=require("crypto"); const file=process.argv[1]; fs.writeFileSync(process.argv[2], crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")+"\\n");' "\$INSTALL_DIR/viocode-runner.mjs" "\$INSTALL_DIR/update-rejected"
    cp "\$INSTALL_DIR/viocode-runner.mjs.prev" "\$INSTALL_DIR/viocode-runner.mjs"
    rm -f "\$INSTALL_DIR/update-pending"
    continue
  fi
  if [ "\$code" -eq "\$AUTH_REJECTED_EXIT" ]; then
    printf '%s\n' "Runner token rejected. Generate a new install command in Settings, then re-run it."
    sleep 300
    continue
  fi
  printf '%s\n' "viocode-runner exited with code \$code; restarting in 5 seconds."
  sleep 5
done
EOF
chmod 700 "$INSTALL_DIR/run.sh"

BIN_DIR="$HOME/.local/bin"
WRAPPER="$BIN_DIR/viocode-runner"
mkdir -p "$BIN_DIR"
cat > "$WRAPPER" <<EOF
#!/bin/sh
set -eu
NODE_BIN="$ESCAPED_NODE"
RUNNER="$ESCAPED_INSTALL/viocode-runner.mjs"
CONFIG_DIR="$ESCAPED_CONFIG"
case " \$* " in
  *" --config-dir "*) exec "\$NODE_BIN" "\$RUNNER" "\$@" ;;
  *) exec "\$NODE_BIN" "\$RUNNER" "\$@" --config-dir "\$CONFIG_DIR" ;;
esac
EOF
chmod 755 "$WRAPPER"

if [ "$OS" = "Darwin" ]; then
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>io.viocode.runner</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>$(xml_escape "$INSTALL_DIR/run.sh")</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>WorkingDirectory</key>
  <string>$(xml_escape "$HOME")</string>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$LOG_DIR/runner.log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$LOG_DIR/runner.log")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$(xml_escape "$SERVICE_PATH")</string>
    <key>HOME</key>
    <string>$(xml_escape "$HOME")</string>
  </dict>
</dict>
</plist>
EOF
  chmod 644 "$PLIST"
else
  mkdir -p "$UNIT_DIR"
  cat > "$UNIT_FILE" <<EOF
[Unit]
Description=Viocode local runner
After=network-online.target

[Service]
Type=simple
ExecStart=/bin/sh "$INSTALL_DIR/run.sh"
Restart=always
RestartSec=10
Environment=HOME=$HOME
Environment="PATH=$ESCAPED_PATH"
StandardOutput=append:$LOG_DIR/runner.log
StandardError=append:$LOG_DIR/runner.log

[Install]
WantedBy=default.target
EOF
  chmod 644 "$UNIT_FILE"
fi

start_service

printf '%s\n' "viocode-runner is installed in $INSTALL_DIR"
printf '%s\n' "Config: $CONFIG_DIR"
printf '%s\n' "Logs: $LOG_DIR/runner.log"
printf '%s\n' "Allowed folders:"
OLDIFS="$IFS"
IFS='
'
for item in $ALLOW_LIST; do
  printf '  %s\n' "$item"
done
IFS="$OLDIFS"
printf '%s\n' "Add another folder later with: ~/.local/bin/viocode-runner allow /path/to/folder"
printf '%s\n' "Permission maximum: $EXISTING_PERMISSIONS"
printf '%s\n' "View or change it with: ~/.local/bin/viocode-runner permissions"
printf '%s\n' "Update later with: ~/.local/bin/viocode-runner update"
printf '%s\n' "Turn automatic updates off with: ~/.local/bin/viocode-runner update --disable"
printf '%s\n' "The service starts on login and restarts after crashes."
printf '%s\n' "To uninstall later, even if the control plane is offline:"
printf '%s\n' "  sh $INSTALL_DIR/uninstall.sh"
