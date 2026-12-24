#!/bin/bash
# Runs the Rust tests and Clippy of some crates on a cloud machine: rust-run.sh <name> <commit> <crate>...
# Progress: ~/job/progress, result: ~/job/report.txt, end marker: ~/job/done
set -u
NAME=$1; SHA=$2; shift 2
W=$HOME/job; rm -rf "$W"; mkdir -p "$W/tmp" "$W/bin"; R=$W/report.txt; T0=$SECONDS
export TMPDIR=$W/tmp/ CARGO_TERM_COLOR=never NO_COLOR=1 CARGO_TARGET_DIR=$W/target PATH=$W/bin:$HOME/.cargo/bin:$PATH
trap 'echo "TOTAL $((SECONDS-T0)) s" >> "$R"; touch "$W/done"' EXIT
note() { echo "$*" | tee -a "$R"; }
step() { local n=$1 t=$SECONDS; shift; echo "$(date +%T) $n" >> "$W/progress"
  "$@" > "$W/$n.log" 2>&1; local rc=$?; note "SETUP $n rc=$rc $((SECONDS-t)) s"; [ $rc = 0 ] || tail -30 "$W/$n.log" >> "$R"; return $rc; }
note "JOB $NAME $SHA crates: $* on $(uname -sm), $(nproc) cores, $(df -h --output=avail "$HOME" | tail -1) free"
git cat-file -e "$SHA^{commit}" 2>/dev/null || git fetch -q origin "$SHA" || { note "STOP: commit not found"; exit 1; }
git worktree add -q --detach "$W/repo" "$SHA" && cd "$W/repo" && [ "$(git rev-parse HEAD)" = "$SHA" ] || { note "STOP: checkout failed"; exit 1; }
note "HEAD $(git rev-parse HEAD)"
command -v rustup > /dev/null || step rustup bash -c 'curl -sSfL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none' || exit 1
step toolchain rustup show || exit 1
V=0.9.154; B=https://github.com/nextest-rs/nextest/releases/download/cargo-nextest-$V; F=cargo-nextest-$V-x86_64-unknown-linux-gnu
prebuilt() { cd "$W/tmp" && curl -sSfLO "$B/$F.tar.gz" && curl -sSfLO "$B/$F.sha256" && sha256sum -c "$F.sha256" --ignore-missing && tar -xzf "$F.tar.gz" -C "$W/bin"; }
export -f prebuilt; export W V B F
cargo nextest --version > /dev/null 2>&1 || step nextest bash -c prebuilt || { rm -f "$W/bin/cargo-nextest"; step nextest-build cargo install --locked cargo-nextest --version $V; } || exit 1
step fixtures node scripts/fixtures/fetch-fixtures.mjs; step fixtures-check node scripts/fixtures/fetch-fixtures.mjs --check || exit 1
step lock cargo metadata --locked --format-version 1
P=(); for c in "$@"; do P+=(-p "$c"); done
# As in CI: opt-level 1 with line tables.
export CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=line-tables-only CARGO_PROFILE_TEST_DEBUG=line-tables-only
echo "$(date +%T) tests" >> "$W/progress"; t=$SECONDS
cargo nextest run --locked "${P[@]}" --profile ci --no-fail-fast > "$W/test.log" 2>&1; rc=$?
note "RESULT tests exit=$rc $((SECONDS-t)) s: $(grep -aE '^ *Summary' "$W/test.log" | tail -1)"
grep -aE '^ *(FAIL|TIMEOUT|SIGKILL|SIGABRT|SIGSEGV) ' "$W/test.log" | sed 's/^ *//' | sort -u | cut -c1-220 | head -60 >> "$R"
[ $rc = 0 ] || { echo "--- first errors"; grep -aE -A8 '^error|panicked at' "$W/test.log" | cut -c1-240 | head -90; } >> "$R"
echo "$(date +%T) clippy" >> "$W/progress"; t=$SECONDS
cargo clippy --locked "${P[@]}" --all-targets -- -D warnings > "$W/clippy.log" 2>&1; rc=$?
note "RESULT clippy exit=$rc $((SECONDS-t)) s"; [ $rc = 0 ] || grep -aE -A8 '^(error|warning)' "$W/clippy.log" | cut -c1-240 | head -60 >> "$R"
note "tracked changes: $(git status --short | wc -l)"
