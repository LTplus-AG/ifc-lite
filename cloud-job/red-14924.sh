#!/bin/bash
# Red proof for #14924 in packages/create: the new test file against the sources from before the fix.
# Prints lines that start with "[#". A test file that does not load counts as LOAD ERROR, not as a red test.
set -u
MAIN=1f31fe977fe2b3ed5e3cff4c19de0148e4de2dff; HEADC=$(git rev-parse HEAD)
for c in $MAIN; do git cat-file -e "$c^{commit}" 2>/dev/null || git fetch -q origin $c || { echo "[# commit $c missing"; exit 1; }; done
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
T=src/in-store/predefined-set-deletion.test.ts; C=packages/create/src/in-store
v() { echo "[# STEP $1"; (cd packages/create && pnpm exec vitest run $T --fsModuleCache=false --reporter=json --outputFile=$O/r.json > $O/log 2>&1); node $O/show.mjs vitest $O/r.json; rm -f $O/r.json; }
back() { for f in "$@"; do git show "$MAIN:$f" > "$f" || exit 1; done; echo "[# files put back: $(git status --porcelain | wc -l | tr -d ' ')"; }
v "0 control, nothing put back"
back $C/deleted-definitions.ts $C/edit/metadata-clone-effective.ts
v "1 only the two create files put back"
back $(git diff --name-only --diff-filter=M $MAIN $HEADC -- packages/mutations/src | grep -v '\.test\.')
pnpm --filter @ifc-lite/mutations build > $O/build 2>&1; echo "[# old mutations built, exit $?"
v "2 create and mutations put back"
git checkout -q $HEADC -- packages
echo "[# END, tracked changes left: $(git status --porcelain | wc -l | tr -d ' ')"
