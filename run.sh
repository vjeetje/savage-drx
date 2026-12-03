#!/bin/zsh
set -euo pipefail
SCRIPT_DIR="${0:A:h}"
# Cleanly stop any stale Savage DRX server from an earlier session so port 8765 serves the latest build
pkill -f "savage-drx/server.py" 2>/dev/null || true
exec /usr/bin/python3 "$SCRIPT_DIR/server.py" --open "$@"
