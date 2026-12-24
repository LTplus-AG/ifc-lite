#!/usr/bin/env bash
# The random sessions before and with the ordered rows, and the differing orders on main.
set -eu -o pipefail
cd "$(git rev-parse --show-toplevel)"; M=packages/mutations; T=$(mktemp -d); MAIN=0f48367f2333bb0c291ef5da864375619fb00847
BEFORE=60223fb3e2b2ccce3d4fe83abc0ed73f339f1831
mkdir "$T/keep"; cp -R $M/src/. "$T/keep/"
src() { rm -rf $M/src; mkdir $M/src; if [ "$1" = new ]; then cp -R "$T/keep/." $M/src/; elif [ "$1" = main ]; then git archive $MAIN $M/src | tar -x; else git archive "$1" $M/src | tar -x; fi; cp bench/*.tmp.test.ts $M/src/; }
trap 'src new; rm -f $M/src/*.tmp.test.ts' EXIT
v() { (cd $M; pnpm exec vitest run --fsModuleCache=false "$@" > "$T/log" 2>&1 || { tail -40 "$T/log"; exit 1; }); grep -aE "^(DIGEST|ORDERS|VERDICT|   session|   replay)|Tests " "$T/log" | cut -c1-600; }
for w in before new again; do
  if [ $w != new ]; then src $BEFORE; else src new; fi
  echo "== $w: $(cat $M/src/indexed-mutation-history.ts $M/src/settled-journal.ts | git hash-object --stdin)"
  DIGEST="$T/digest.$w" v digest.tmp; ROLE=find CASES="$T/cases.$w" DIGEST="$T/orders.$w" v orders.tmp
done
for f in digest orders cases; do
  cmp "$T/$f.before" "$T/$f.again" > /dev/null && echo "$f: before is the same twice" || echo "$f: NOT REPEATABLE"
  cmp "$T/$f.before" "$T/$f.new" > /dev/null && echo "$f: SAME before and new" || { echo "$f: DIFFERENT before and new"; diff "$T/$f.before" "$T/$f.new" | head -6; }
done
ROLE=check WHO=branch CASES="$T/cases.new" v orders.tmp | grep VERDICTS
src main; ROLE=check WHO=main CASES="$T/cases.new" v orders.tmp
