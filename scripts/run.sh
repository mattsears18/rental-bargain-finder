#!/usr/bin/env bash
# Usage: scripts/run.sh [full|new]   (cron-friendly; reads the key from ~/.config/bargain-ranker.env)
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; [ -f "$HOME/.config/bargain-ranker.env" ] && . "$HOME/.config/bargain-ranker.env"; set +a
exec npx tsx src/cli.ts --mode "${1:-full}"
