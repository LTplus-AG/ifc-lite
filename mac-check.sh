#!/usr/bin/env bash
# Two-tab check of "Clear stored models" (#14851) with a viewer that CI built.
#   bash mac-check.sh <artifact id of viewer-dist> <commit it was built for> <ifc-lite checkout with node_modules> [options of check-stored-models.mjs]
# Downloads only that one build, into a new empty folder of its own, and deletes the folder at the end, also after an error.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); id=$1 commit=$2 repo=$(cd "$3" && pwd); shift 3
port=${PORT:-4631} server=
box=$(mktemp -d "${TMPDIR:-/tmp}/stored-models-check.XXXXXX") || exit 2
done_() { [ -n "$server" ] && kill "$server" 2>/dev/null; wait 2>/dev/null; rm -rf "$box"; [ -e "$box" ] && echo "NOT DELETED: $box" || echo "deleted: $box"; }
trap done_ EXIT
trap 'exit 130' INT TERM
api=repos/LTplus-AG/ifc-lite/actions/artifacts/$id
head=$(gh api "$api" --jq 'select(.name == "viewer-dist" and .expired == false) | .workflow_run.head_sha') || exit 2
[ "$head" = "$commit" ] || { echo "artifact $id is not a current viewer build of $commit but of '${head}'"; exit 2; }
if curl -s -o /dev/null "http://localhost:$port/"; then echo "port $port is taken; set PORT"; exit 2; fi
gh api "$api/zip" > "$box/viewer.zip" && mkdir "$box/dist" && unzip -q "$box/viewer.zip" -d "$box/dist" && rm "$box/viewer.zip" || { echo "download failed"; exit 2; }
[ -f "$box/dist/index.html" ] || { echo "no index.html in the build"; exit 2; }
node "$here/serve.mjs" "$box/dist" "$port" > "$box/serve.log" 2>&1 & server=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do curl -sf -o /dev/null "http://localhost:$port/" && break; sleep 0.5; done
node "$here/check-stored-models.mjs" --repo "$repo" --url "http://localhost:$port" --work "$box/work" "$@"
code=$?; echo "exit code $code"; exit $code
