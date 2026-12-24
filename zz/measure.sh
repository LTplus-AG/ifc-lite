#!/bin/bash
# temporary measurement for #14931, not for merging: zz/measure.sh <commit of the fix>
# 1. the fix by itself: new tests, red without it, all arrangement tests, clippy.
# 2. this checkout (the fix plus counters, ZZ_OLD=1 = the old loop): times, and every mesh of every model with both loops.
set -u
FIX=$1; T=$PWD; O=$HOME/job/zz; mkdir -p "$O"; : > "$O/out.txt"
export CARGO_TERM_COLOR=never PATH="$HOME/.cargo/bin:$PATH"
say() { echo "$*" | tee -a "$O/out.txt"; }
node scripts/fixtures/fetch-fixtures.mjs > "$O/fixtures.log" 2>&1; say "RESULT fixtures rc=$?"

git cat-file -e "$FIX^{commit}" 2>/dev/null || git fetch -q origin "$FIX"
git worktree add -q --detach "$HOME/job/fix" "$FIX" && cd "$HOME/job/fix" || { say "RESULT no checkout of the fix"; exit 1; }
export CARGO_TARGET_DIR=$HOME/job/target-fix CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
t() { local n=$1; shift; "$@" > "$O/$n.log" 2>&1; say "RESULT $n rc=$? $(grep -E '^test result|^error' "$O/$n.log" | sort | uniq -c | head -3 | tr -s ' ' | tr '\n' ' ')"; }
G=(cargo test -p ifc-lite-geometry)
t new-tests "${G[@]}" --test issue_14931_early_operand_refusal
t arrangement-tests "${G[@]}" --lib kernel::arrangement
t budget-tests "${G[@]}" --test issue_1109_budget --test issue_7688_subtract_budget --test issue_14149_budget_spent_by_a_miss --test issue_7292_sloped_coplanar_difference --test m1_budget
t file-size cargo test -p ifc-lite-processing --test module_size_ratchet
t clippy cargo clippy -p ifc-lite-geometry --all-targets -- -D warnings
git cat-file -e "$FIX~1^{commit}" 2>/dev/null || git fetch -q --deepen=50 origin "$FIX"
git checkout -q "$FIX~1" -- rust/geometry/src || say "RESULT parent of the fix is missing"
t WITHOUT-THE-FIX "${G[@]}" --test issue_14931_early_operand_refusal
grep -E '^test .*FAILED|exact checks for' "$O/WITHOUT-THE-FIX.log" | sort -u | tee -a "$O/out.txt"
rm -rf "$CARGO_TARGET_DIR"; unset CARGO_TARGET_DIR CARGO_PROFILE_DEV_OPT_LEVEL CARGO_PROFILE_TEST_OPT_LEVEL CARGO_PROFILE_DEV_DEBUG CARGO_PROFILE_TEST_DEBUG

cd "$T"; export CARGO_PROFILE_PROFILING_LTO=off CARGO_PROFILE_PROFILING_CODEGEN_UNITS=16
cargo build --profile profiling -p ifc-lite-processing --example zz_hash > "$O/b1.log" 2>&1; say "RESULT build models rc=$?"
cargo test --profile profiling -p ifc-lite-geometry --test zz_times --no-run > "$O/b2.log" 2>&1; say "RESULT build times rc=$?"
Q=$(grep -o '[^ (]*deps/zz_times[^ )]*' "$O/b2.log")
# One at a time and before the models, so that nothing else runs during the times.
for run in new old new old; do
  E=(); [ $run = old ] && E=(ZZ_OLD=1)
  env ${E[@]+"${E[@]}"} D="24576 49152 98304" timeout 900 "$Q" --nocapture 2>/dev/null | grep -oE 'ZT .*|ZZ disc.*' \
    | sed -E 's/ZZ disc.*\| cross_pairs ([0-9]+ms).*mixed_build ([0-9]+ms).*arrange_pairs ([0-9]+ms).*/   pair loop \1, build \2, pair finding \3/' | sed "s/^/$run /" | tee -a "$O/out.txt"
  [ "${PIPESTATUS[0]}" != 124 ] || say "$run loop cut off after 15 minutes"
done

B=$PWD/target/profiling/examples/zz_hash
{ find -L tests/models rust -name target -prune -o -iname '*.ifc' -size +0 -printf '%s %p\n'; } | sort -rn | cut -d' ' -f2- > "$O/list"
one() { n=$(echo "$2" | md5sum | cut -c1-12); [ "$1" = old ] && export ZZ_OLD=1
  RAYON_NUM_THREADS=2 timeout 1500 "$B" "$2" > "$O/$1-$n.txt" 2>/dev/null || echo "BAD $? $1 $2" >> "$O/bad.txt"; }
export -f one; export B O
P=$(( $(nproc) / 2 )); [ "$P" -ge 1 ] || P=1
while IFS= read -r f; do printf 'new\0%s\0old\0%s\0' "$f" "$f"; done < "$O/list" | xargs -0 -n2 -P"$P" bash -c 'one "$1" "$2"' _
python3 - "$O" <<'P' | tee -a "$O/out.txt"
import glob, os, re, sys
from collections import Counter
O = sys.argv[1]
def read(p):
    m, f, peak, ms = Counter(), Counter(), None, {}
    for l in open(p, errors='replace'):
        l = l.rstrip('\n')
        if l.startswith('ZZM '): m[l[4:]] += 1
        elif l.startswith('ZZE '): k, v = l.split(' #')[-1].split(' '); ms[k] = v
        elif l.startswith('ZZT '): ms['model'] = l.split(' ')[-1]
        elif l.startswith('ZZF '): f[re.sub(r'^ZZF .*? (\d+) x ', r'\1 x ', l)] += 1
        elif l.startswith('ZZ '):
            q = re.search(r'^ZZ (.*?) esc_peak=(\d+) inc_peak=\d+ elem_peak=(\d+)', l); peak = (q[1], int(q[2]), int(q[3]))
    return m, f, peak, ms
n = meshes = tris = changed = 0; peaks = []; out = []
for p in sorted(glob.glob(f'{O}/new-*.txt')):
    q = p.replace('/new-', '/old-')
    if not os.path.exists(q): continue
    a, b = read(q), read(p)
    if not a[2] or not b[2]: continue
    n += 1; meshes += sum(b[0].values()); peaks.append((a[2][1], b[2][1], a[2][2], b[2][2], b[2][0]))
    if a[0] != b[0] or a[1] != b[1]:
        changed += 1; out.append(f'CHANGED {b[2][0]} (whole model {a[3].get("model")} -> {b[3].get("model")})')
        for tag, x, y in (('before', a, b), ('after', b, a)):
            out += [f'  {tag} #{l.split(" #", 1)[-1]} time {x[3].get(l.split(" #", 1)[-1].split(" ")[0], "under 0.5ms")}' for l in (x[0] - y[0])] + [f'  {tag} refusals {l}' for l in (x[1] - y[1])]
bad = open(f'{O}/bad.txt').read().split('\n')[:-1] if os.path.exists(f'{O}/bad.txt') else []
print(f'RESULT models listed {sum(1 for _ in open(O + "/list"))}, compared {n}, meshes {meshes}, models with a difference {changed}, failed runs {len(bad)}')
for l in bad[:10]: print(l)
for l in out[:80]: print(l[:230])
print('PEAK exact checks per cut and per element, before -> after:')
for a, b, c, d, f in sorted(peaks, key=lambda x: -max(x[0], x[2]))[:12]: print(f'  cut {a} -> {b}, element {c} -> {d}  {os.path.basename(f)[:60]}')
for a, b, c, d, f in peaks:
    if b > a or d > c: print(f'  HIGHER cut {a} -> {b}, element {c} -> {d} {os.path.basename(f)[:60]}')
P
split -C 1700 -d -a 2 "$O/out.txt" "$O/part-"
say "RESULT done"
