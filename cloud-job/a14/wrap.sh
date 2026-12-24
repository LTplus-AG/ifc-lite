#!/usr/bin/env bash
# wrap.sh <script>: makes sure Rust is there, runs the script, and leaves
# its output in $W/short.txt, its messages in $W/progress, and $W/done at the end.
set -u
W=${W:-$HOME/cmp}; mkdir -p "$W"; rm -f "$W/done" "$W/short.txt"; : >"$W/progress"
trap 'touch "$W/done"' EXIT
here=$(cd "$(dirname "$0")" && pwd)
command -v cargo >/dev/null || { [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"; }
command -v cargo >/dev/null || { curl -sSfL https://sh.rustup.rs | sh -s -- -y --profile minimal >"$W/rustup.log" 2>&1; . "$HOME/.cargo/env"; }
(cd "$here" && { rustup show active-toolchain || rustup toolchain install; } && rustup component add clippy) >"$W/toolchain.log" 2>&1
echo "start $(date -u +%T) commit $(git -C "$here" rev-parse HEAD) $(cd "$here" && rustc --version 2>&1 | tail -n1) cores $(nproc)" >>"$W/progress"
(cd "$here" && bash "$here/$1") >"$W/short.txt" 2>>"$W/progress"; rc=$?
echo "end $(date -u +%T) rc=$rc" >>"$W/progress"
[ -s "$W/short.txt" ] || tail -c 1500 "$W/toolchain.log" "$W/progress" >"$W/short.txt"
