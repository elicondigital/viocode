#!/bin/sh
# Uninstall the per-user viocode-runner service and files.
# Usage:
#   curl -fsSL <control-plane>/runner/uninstall.sh | sh
# Safe to run twice. Does not delete repositories or worktrees.

set -eu

[ -n "${HOME:-}" ] || {
  printf '%s\n' "HOME is not set." >&2
  exit 1
}

OS="$(uname -s)"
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

if [ "${VIOCODE_RUNNER_SKIP_SERVICE:-}" != "1" ]; then
  if [ "$OS" = "Darwin" ]; then
    if command -v launchctl >/dev/null 2>&1; then
      launchctl bootout "gui/$(id -u)/io.viocode.runner" >/dev/null 2>&1 || true
      launchctl unload "$PLIST" >/dev/null 2>&1 || true
    fi
  else
    if command -v systemctl >/dev/null 2>&1; then
      systemctl --user disable --now viocode-runner.service >/dev/null 2>&1 || true
      systemctl --user stop viocode-runner.service >/dev/null 2>&1 || true
    fi
  fi
fi

rm -f "$INSTALL_DIR/viocode-runner.mjs" "$INSTALL_DIR/run.sh"
rmdir "$INSTALL_DIR" >/dev/null 2>&1 || rm -rf "$INSTALL_DIR"
rm -rf "$CONFIG_DIR"
rm -rf "$LOG_DIR"

if [ "$OS" = "Darwin" ]; then
  rm -f "$PLIST"
else
  rm -f "$UNIT_FILE"
  if [ "${VIOCODE_RUNNER_SKIP_SERVICE:-}" != "1" ] && command -v systemctl >/dev/null 2>&1; then
    systemctl --user daemon-reload >/dev/null 2>&1 || true
  fi
fi

printf '%s\n' "viocode-runner has been removed from this user account."
printf '%s\n' "Repositories and worktrees were left in place."
