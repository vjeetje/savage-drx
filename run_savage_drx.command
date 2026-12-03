#!/bin/zsh
set -euo pipefail
SCRIPT_DIR="${0:A:h}"
cd "$SCRIPT_DIR"
pkill -f "savage-drx/server.py" 2>/dev/null || true
exec /usr/bin/python3 "$SCRIPT_DIR/server.py" --open
