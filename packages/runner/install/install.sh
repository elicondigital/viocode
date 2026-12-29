#!/bin/sh
# Install viocode-runner as a per-user background service.
# Usage:
#   curl -fsSL <control-plane>/runner/install.sh | sh -s -- --server <url> --token <token> [--repo <path>] [--name <label>]

set -eu

DEFAULT_SERVER=""
AUTH_REJECTED_EXIT=78

usage() {
  cat <<'EOF'
Install viocode-runner as a per-user background service.

Usage:
  curl -fsSL <control-plane>/runner/install.sh | sh -s -- --server <url> [--token <token>] [--repo <path>] [--name <label>]

Requires Node.js 22 or newer. Does not need a Viocode git checkout or sudo.
EOF
}

die() {
  printf '%s\n' "$1" >&2
  exit 1
}

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is required to install viocode-runner."
}

SERVER="${DEFAULT_SERVER}"
TOKEN=""
REPO=""
NAME=""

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

OS="$(uname -s)"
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
NODE_BIN="$(node -p "process.execPath")"
[ -x "$NODE_BIN" ] || die "Could not resolve the Node.js executable."

if [ -n "$REPO" ]; then
  case "$REPO" in
    /*) ;;
    *) REPO="$(pwd)/$REPO" ;;
  esac
  [ -d "$REPO" ] || die "Repository path does not exist: $REPO"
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

TOOL_PATH="$HOME/.local/bin:$HOME/bin:$HOME/.cargo/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:$HOME/.asdf/shims:$HOME/n/bin"
TOOL_PATH="$TOOL_PATH:/opt/homebrew/bin:/opt/homebrew/sbin:/home/linuxbrew/.linuxbrew/bin:/usr/local/bin"
TOOL_PATH="$TOOL_PATH:/usr/bin:/bin:/usr/sbin:/sbin"

stop_existing() {
  if [ "${VIOCODE_RUNNER_SKIP_SERVICE:-}" = "1" ]; then
    return 0
  fi
  if [ "$OS" = "Darwin" ]; then
    if command -v launchctl >/dev/null 2>&1; then
      launchctl bootout "gui/$(id -u)/io.viocode.runner" >/dev/null 2>&1 || true
      launchctl unload "$PLIST" >/dev/null 2>&1 || true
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
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    launchctl enable "gui/$(id -u)/io.viocode.runner" >/dev/null 2>&1 || true
    launchctl kickstart -k "gui/$(id -u)/io.viocode.runner" >/dev/null 2>&1 || true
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
printf '%s\n' "Downloading viocode-runner from $BUNDLE_URL"
curl -fsSL "$BUNDLE_URL" -o "$TMPDIR_INSTALL/bundle.tgz" || die "Could not download the runner bundle from $BUNDLE_URL"
tar -tzf "$TMPDIR_INSTALL/bundle.tgz" >/dev/null 2>&1 || die "The runner bundle from $BUNDLE_URL is not a valid archive."
tar -xzf "$TMPDIR_INSTALL/bundle.tgz" -C "$TMPDIR_INSTALL"
[ -f "$TMPDIR_INSTALL/viocode-runner.mjs" ] || die "The runner bundle did not contain viocode-runner.mjs."

stop_existing

mkdir -p "$INSTALL_DIR" "$CONFIG_DIR" "$LOG_DIR"
chmod 700 "$CONFIG_DIR"
cp "$TMPDIR_INSTALL/viocode-runner.mjs" "$INSTALL_DIR/viocode-runner.mjs"
chmod 644 "$INSTALL_DIR/viocode-runner.mjs"

# Config is owner-only. The token is stored separately from the service definition.
{
  printf '{\n'
  printf '  "server": %s' "$(node -p "JSON.stringify(process.argv[1])" "$SERVER")"
  if [ -n "$REPO" ]; then
    printf ',\n  "repo": %s' "$(node -p "JSON.stringify(process.argv[1])" "$REPO")"
  fi
  if [ -n "$NAME" ]; then
    printf ',\n  "name": %s' "$(node -p "JSON.stringify(process.argv[1])" "$NAME")"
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
export PATH="$TOOL_PATH\${PATH:+:\$PATH}"
NODE_BIN="$NODE_BIN"
RUNNER="$INSTALL_DIR/viocode-runner.mjs"
CONFIG_DIR="$CONFIG_DIR"
AUTH_REJECTED_EXIT=$AUTH_REJECTED_EXIT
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
    <string>$(xml_escape "$TOOL_PATH")</string>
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
Environment=PATH=$TOOL_PATH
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
printf '%s\n' "The service starts on login and restarts after crashes."
