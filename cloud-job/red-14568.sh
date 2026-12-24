#!/bin/bash
# Red proof for the text fix of #14568: puts the changed sources back to the commit before it and lists the tests that fail then.
# Prints lines that start with "[#". A test file that does not load counts as LOAD ERROR, not as a red test. The built packages stay new.
set -u
FIX=$(git log --format=%H --grep='IFC5 and Parquet exports and in queries' -1); OLD=$FIX~1; HEADC=$(git rev-parse HEAD)
[ -n "$FIX" ] || { echo "[# fix commit not found"; exit 1; }
O=$(mktemp -d)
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
    bad.forEach((a, i) => console.log(`[#   RED ${a.title.slice(0, 80)}${i ? '' : ' | ' + cut(a.failureMessages[0], 75)}`));
  }
} else {
  const lines = text.split('\n'); let red = 0; const out = [];
  lines.forEach((l, i) => { const m = l.match(/^\s*not ok \d+ - (.*)/); if (!m) return;
    const part = lines.slice(i + 1, i + 25).join('\n'); if (/failureType: 'subtestsFailed'/.test(part)) return;
    const e = part.match(/error: (?:\|-\n)?\s*(.*)/); out.push(`[#   RED ${m[1].slice(0, 80)}${red++ ? '' : ' | ' + cut(e?.[1], 75)}`); });
  console.log(`[#   ${red} red, ${lines.filter(l => /^\s*ok \d+ - /.test(l)).length} ok lines`); out.forEach(l => console.log(l));
}
J
SRC=$(git diff --name-only $OLD $FIX -- packages apps | grep '\.ts$' | grep -v '\.test\.ts$')
v() { local p=$1; shift; echo "[# $STATE $p"; (cd packages/$p && pnpm exec vitest run "$@" --reporter=json --outputFile=$O/r.json > $O/log 2>&1); node $O/show.mjs vitest $O/r.json; rm -f $O/r.json; }
tests() {
  v data src/step-serializers.test.ts
  v parser test/effective-entity-literal.test.ts
  v export src/ifc5-effective-rows.test.ts src/parquet-exporter.test.ts
  v sdk src/headless/session-readback.test.ts
  v rules src/filter/filter-evaluate-absent-name.test.ts
  for t in src/components/viewer/commandPaletteJsonExport.effective.test.ts src/components/viewer/properties/overlayAttributes.test.ts src/lib/lists/adapter.live-overlay.test.ts src/sdk/adapters/query-adapter.read-back.test.ts; do
    echo "[# $STATE viewer ${t##*/}"; (cd apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-timeout=120000 --test-reporter=tap "$t" > $O/r.tap 2>&1); node $O/show.mjs tap $O/r.tap; done
}
STATE=NEW; tests
for f in $SRC; do git show "$OLD:$f" > "$f"; done
echo "[# sources put back: $(git status --porcelain | wc -l | tr -d ' ')"
STATE=OLD; tests
git checkout -q "$HEADC" -- packages apps
F=packages/create/src/in-store/_emit-helpers.ts; A=597749f64474a41a533b25dd57ddfacd625a4b96
STATE=NEW; v create src/in-store/split-identity.test.ts
git show "$A:$F" > "$F"; echo "[# only _emit-helpers.ts put back: $(git status --porcelain | wc -l | tr -d ' ')"
STATE=OLD; v create src/in-store/split-identity.test.ts
git checkout -q "$HEADC" -- packages apps
echo "[# END, tracked changes left: $(git status --porcelain | wc -l | tr -d ' ')"
