#!/bin/bash
# Red proof for M7's second PR: puts source files back to an older commit and lists the tests that fail then.
# Prints lines that start with "[#". A test file that does not load counts as LOAD ERROR, not as a red test.
set -u
MAIN=ab5f0a526bd4cdbb4a2bc218fb7622a44908574c; OLD=$(git rev-parse HEAD~1); HEADC=$(git rev-parse HEAD)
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
M=packages/mutations/src
step "0a control, nothing put back" $HEADC vitest overlay-snapshot.test.ts
step "0b control, nothing put back" $HEADC vitest quantity-history.test.ts
step "0c control, nothing put back" $HEADC vitest replaced-set-members.test.ts
step "0d control, nothing put back" $HEADC vitest create-set-again.test.ts
step 1-14806 $MAIN vitest overlay-snapshot.test.ts $M/overlay-restores.ts $M/sparse-atomic.ts $M/synchronous-edit.ts $M/mutable-property-view.ts
step 2-14666 $MAIN vitest quantity-history.test.ts $M/quantity-history-before.ts $M/quantity-replay.ts
step 3-14667 $MAIN vitest replaced-set-members.test.ts $M/property-overlay-ops.ts $M/quantity-overlay-ops.ts
step 4-14735 $OLD vitest create-set-again.test.ts $M/set-overlay-replay.ts $M/property-overlay-ops.ts $M/quantity-overlay-ops.ts
step 5-later $OLD vitest quantity-history.test.ts $M/quantity-replay.ts
step 6-later $OLD vitest replaced-set-members.test.ts $M/replaced-set-members.ts
echo "[# END, tracked changes left: $(git status --porcelain | wc -l | tr -d ' ')"
