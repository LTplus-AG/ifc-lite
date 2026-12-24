#!/bin/bash
# Scan time of a streamed file with and without #14796. Usage: a6-scan.sh <base commit> <job scripts folder> [scale] [runs]
# Runs inside the built checkout of the commit to measure. The base uses the same built packages; only the viewer sources differ.
set -eu
BASE=$1 HERE=$2 SCALE=${3:-1} RUNS=${4:-5} AFTER=$PWD; B=$(mktemp -d)/base
git cat-file -e "$BASE^{commit}" 2>/dev/null || git fetch -q origin "$BASE"
git diff --quiet "$BASE" HEAD -- packages rust || { echo "STOP: packages differ"; exit 1; }
mkdir -p "$B"; git archive "$BASE" apps/viewer package.json tsconfig.json | tar -x -C "$B"
ln -s "$AFTER/packages" "$B/packages"; ln -s "$AFTER/node_modules" "$B/node_modules"
ln -s "$AFTER/apps/viewer/node_modules" "$B/apps/viewer/node_modules"
echo "RESULT before $BASE after $(git rev-parse HEAD)"
SCAN_ONLY=1 node "$HERE/measure.mjs" --before "$B" --after "$AFTER" --dir "$(dirname "$B")/files" --scale "$SCALE" --runs "$RUNS" --only ascending,scattered | sed -u 's/^/RESULT /'
rm -rf "$(dirname "$B")"
