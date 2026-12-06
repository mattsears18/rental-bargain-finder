#!/usr/bin/env bash
# Copy a new listings CSV into the report and push so GitHub Pages rebuilds.
# Usage: report/scripts/publish.sh /path/to/rent-ratio-YYYY-MM-DD.csv
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 /path/to/rent-ratio-YYYY-MM-DD.csv" >&2
  exit 1
fi
SRC=$1
if [[ ! -f "$SRC" ]]; then
  echo "No such file: $SRC" >&2
  exit 1
fi

base="$(basename "$SRC")"
if [[ "$base" =~ rent-ratio-([0-9]{4}-[0-9]{2}-[0-9]{2}) ]]; then
  DATE="${BASH_REMATCH[1]}"
else
  DATE="$(date +%F)"
fi

mkdir -p report/data
[[ "$(realpath "$SRC")" == "$(realpath report/data/listings.csv)" ]] || cp "$SRC" report/data/listings.csv
# keep the report's copy of the shared model identical to /shared (Pages deploys only report/)
cp shared/returns.js shared/returns.d.ts shared/appreciation.json report/shared/
python3 - "$DATE" << 'PY'
import json, sys
from pathlib import Path
date = sys.argv[1]
Path("report/data/meta.json").write_text(json.dumps({
    "date": date,
    "source": "report/data/listings.csv",
    "area": "Fayette and Madison Counties, KY",
}, indent=2) + "\n")
PY

git add report/data/listings.csv report/data/meta.json report/shared
if git diff --cached --quiet; then
  echo "No changes to publish."
  exit 0
fi
git commit -m "Update rent-ratio listings for ${DATE}."
git push
echo "Pushed. GitHub Pages will rebuild from report/."
