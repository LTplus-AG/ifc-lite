#!/usr/bin/env bash
# start.sh: the needle comparison on a fleet machine. Everything it writes goes to a folder of its own, results to $OUT.
set -uo pipefail; H=$(cd "$(dirname "$0")" && pwd); mkdir -p target; export A12=$(mktemp -d "$PWD/target/a12.XXXX") CORES=6 CARGO_BUILD_JOBS=6; T=$(mktemp -d); cp "$H"/* "$T/"
trap 'git worktree remove --force "$A12/meshes/src" 2>/dev/null; rm -rf "$A12" "$T"' EXIT; export CARGO_TARGET_DIR=$A12/target
[ ! -x "$HOME/build-workers/ifc-models" ] || "$HOME/build-workers/ifc-models" "$PWD" 2>&1 | tail -1
node scripts/fixtures/fetch-fixtures.mjs --check || exit 9
nice -n 10 bash "$T/needles.sh" > "$A12/needles.log" 2>&1; rc=$?; O=${OUT:-$PWD/target/a12-needles}; mkdir -p "$O"; cp "$A12"/{needles.log,own.txt,world.txt,cases.txt,list-0.txt,list-1.txt} "$O/" 2>/dev/null
cat "$A12"/parts/part-*.txt | head -c 200000; echo "DONE exit $rc"; exit $rc
