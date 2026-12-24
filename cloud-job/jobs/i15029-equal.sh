#!/bin/bash
# i15029-equal.sh <commit of #15029> <commit before the fix>: Rust shared cases, then again with merged.rs as it was before.
# Result: ~/job/summary.txt, failures: ~/job/detail-1.txt, end marker: ~/job/done
set -u
SHA=$1 OLD=$2; W=$HOME/job; mkdir -p "$W/tmp"; : > "$W/summary.txt"; : > "$W/fail"
export TMPDIR=$W/tmp/ CARGO_TERM_COLOR=never NO_COLOR=1
say() { echo "RESULT $*" | cut -c1-300 | tee -a "$W/summary.txt"; }
finish() { say "total $SECONDS s"; cut -c1-240 "$W/fail" | head -c 1700 > "$W/detail-1.txt"; touch "$W/done"; }
trap finish EXIT
stop() { say "STOP $*"; exit 1; }
run() { local n=$1 t=$SECONDS c; shift; echo "$(date +%T) $n" >> "$W/progress"; "$@" > "$W/$n.log" 2>&1; c=$?
  say "$n exit=$c $((SECONDS-t)) s $(grep -a '^test result' "$W/$n.log" | cut -c1-60 | tr '\n' ' ')"
  [ $c = 0 ] || { echo "== $n"; grep -aE -A9 '^error|panicked at' "$W/$n.log" | head -40; } >> "$W/fail"; return $c; }
for c in "$SHA" "$OLD"; do git cat-file -e "$c^{commit}" 2>/dev/null || git fetch -q --depth=1 origin "$c" || stop "commit $c not found"; done
git worktree add -q --detach "$W/repo" "$SHA" && cd "$W/repo" && [ "$(git rev-parse HEAD)" = "$SHA" ] || stop "checkout failed"
say "HEAD $SHA, $(nproc) cores"
P=(cargo test -p ifc-lite-export --no-fail-fast --test step_log_parity --test step_log_select_parity --test issue_15019_export_warnings)
run clippy cargo clippy -p ifc-lite-export --lib --test step_log_parity -- -D warnings
run shared-cases "${P[@]}" || exit 1
F=rust/export/src/step_log/merged.rs
git show "$OLD:$F" > "$F"; git diff --quiet HEAD -- "$F" && stop "the old merged.rs is the same, no proof"
"${P[@]}" > "$W/red.log" 2>&1; c=$?
if grep -qaE '^error(\[|: could not compile)' "$W/red.log"; then say "with the old merged.rs: DOES NOT COMPILE, no proof"
else say "with the old merged.rs exit=$c (must not be 0): $(grep -aE '^test .*FAILED$' "$W/red.log" | sort -u | tr '\n' ' ') $(grep -aoE 'merged-[a-z-]+' "$W/red.log" | sort -u | tr '\n' ' ')"; fi
