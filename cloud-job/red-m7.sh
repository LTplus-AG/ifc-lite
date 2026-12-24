#!/bin/bash
# Red proof for M7's first PR: puts source files back to an older commit and lists the tests that fail then.
# Prints lines that start with "[#". A test file that does not load counts as LOAD ERROR, not as a red test.
set -u
MAIN=4ac5bb01bda6775d398ff47dfcc04359cc479e68; OLD=2fff915d7893a23af1095e08771d37c694f38d53; HEADC=$(git rev-parse HEAD)
STEP4=$(git rev-parse HEAD~1)   # the #14743 commit, parent of the #14829 commit
for c in $MAIN $OLD; do git cat-file -e "$c^{commit}" 2>/dev/null || git fetch -q origin $c || { echo "[# commit $c missing"; exit 1; }; done
O=$(mktemp -d); ROOT=$PWD
cat > $O/show.mjs <<'J'
import fs from 'node:fs';
const [kind, file] = process.argv.slice(2); const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
const cut = (s, n) => String(s ?? '').replace(/\u001b\[[0-9;]*m/g, '').split('\n').map(l => l.trim()).filter(Boolean)[0]?.slice(0, n) ?? '';
if (kind === 'vitest') {
  if (!text) { console.log('[#   LOAD ERROR: no result file'); process.exit(); }
  const r = JSON.parse(text);
  for (const f of r.testResults) {
    const bad = f.assertionResults.filter(a => a.status === 'failed');
    if (f.status === 'failed' && !bad.length) console.log('[#   LOAD ERROR ' + cut(f.message, 150));
    console.log(`[#   ${bad.length} red, ${f.assertionResults.filter(a => a.status === 'passed').length} green`);
    for (const a of bad) console.log(`[#   RED ${a.title.slice(0, 95)} | ${cut(a.failureMessages[0], 75)}`);
  }
} else {
  const lines = text.split('\n'); let red = 0; const out = [];
  lines.forEach((l, i) => { const m = l.match(/^\s*not ok \d+ - (.*)/); if (!m) return;
    const part = lines.slice(i + 1, i + 25).join('\n'); if (/failureType: 'subtestsFailed'/.test(part)) return;
    const e = part.match(/error: (?:\|-\n)?\s*(.*)/); red++; out.push(`[#   RED ${m[1].slice(0, 95)} | ${cut(e?.[1], 75)}`); });
  console.log(`[#   ${red} red, ${lines.filter(l => /^\s*ok \d+ - /.test(l)).length} ok lines`); out.forEach(l => console.log(l));
}
J
step() { # label, commit, test kind, test file, source files...
  local n=$1 c=$2 kind=$3 t=$4; shift 4; echo "[# STEP $n"
  for f in "$@"; do if git cat-file -e "$c:$f" 2>/dev/null; then git show "$c:$f" > "$f"; else rm -f "$f"; fi; done
  [ -n "$(git status --porcelain)" ] || echo "[#   NOTHING PUT BACK"
  if [ $kind = vitest ]; then (cd packages/mutations && pnpm exec vitest run "src/$t" --reporter=json --outputFile=$O/r.json > $O/log 2>&1); node $O/show.mjs vitest $O/r.json
  else (cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap "$t" > $O/r.tap 2>&1); node $O/show.mjs tap $O/r.tap; fi
  git checkout -q "$HEADC" -- packages apps; rm -f $O/r.json $O/r.tap
}
M=packages/mutations/src; V=apps/viewer/src/store/slices
VIEW=$(git diff --name-only "$STEP4~1" "$STEP4" -- apps/viewer/src | grep -v '\.test\.')
step "0 control, nothing put back (NOTHING PUT BACK is right here)" $HEADC vitest merge-compound-records.test.ts
step 1-14741 $MAIN vitest compound-order.test.ts $M/new-entity-map.ts $M/reference-slot-index.ts $M/sparse-overlay.ts
step 2-14739 $MAIN vitest quantity-deletion-redo.test.ts $M/apply-mutations.ts $M/mutable-property-view.ts
step 3-14779 $MAIN vitest merge-compound-records.test.ts $M/compound-recording.ts $M/cooperative-overlay-access.ts $M/merge-overlay-state.ts $M/mutable-property-view.ts
step 4a-14743 $MAIN tap src/store/slices/mutation-history-restore-position.test.ts $VIEW $V/mutationSlice.authoringActions.ts
step 4b-14743 $MAIN tap src/sdk/adapters/store-adapter.collab.test.ts $VIEW $V/mutationSlice.authoringActions.ts
step 5-14829 $STEP4 tap src/store/slices/mutation-history-restore-position.test.ts $V/mutationSlice.authoringActions.ts
step 6-later $OLD vitest quantity-deletion-redo.test.ts $M/mutable-property-view.ts
step 7-later $OLD vitest merge-compound-records.test.ts $M/merge-compound-records.ts
step 8-later $OLD tap src/store/slices/mutation-history-restore-position.test.ts $V/mutation-room-history.ts $V/mutation-modelling-records.ts
echo "[# END, tracked changes left: $(git status --porcelain | wc -l | tr -d ' ')"
