#!/usr/bin/env bash
# Runs a command on a virtual 1366x768 screen with a window manager and a session bus (CI only).
set -euo pipefail
exec xvfb-run -a -s "-screen 0 1366x768x24" dbus-run-session -- \
  bash -c 'openbox >/dev/null 2>&1 & "$@"' _ "$@"
