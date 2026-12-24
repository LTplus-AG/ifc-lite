#!/bin/bash
# reader-timing.sh <model.ifc>...   run in a prepared checkout of 6797eb8ecf (packages built); compares with the reader of 987abe7ac7
H=$(cd "$(dirname "$0")" && pwd); W=$(pwd); OLD=987abe7ac7a344859dcb776e02bf1c25972c823d
rm -rf packages/parser-old; cp -a packages/parser packages/parser-old
for f in classification-resolver.ts classification-usage-tree.ts; do git show "$OLD:packages/parser/src/$f" > "packages/parser-old/src/$f" || { echo "RC OLD FILE MISSING"; exit 1; }; done
echo "RC different files: $(diff -rq packages/parser/src packages/parser-old/src | wc -l | tr -d ' ') (2 expected)"
cp "$H/reader-timing.mjs" apps/viewer/zz-reader-timing.mjs; r=0
for m in "$@"; do echo "RC == $(basename "$m")"; (cd apps/viewer && node --max-old-space-size=12000 --import tsx zz-reader-timing.mjs "$W" "$W/$m") || { echo "RC FAILED $m"; r=1; }; done
rm -rf packages/parser-old apps/viewer/zz-reader-timing.mjs; exit $r
