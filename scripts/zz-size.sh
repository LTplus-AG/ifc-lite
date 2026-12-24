#!/bin/bash
# Bytes of the browser engine's core bundle, with the settings of scripts/build-wasm.sh. Not for merging.
set -e
unset RUSTFLAGS CARGO_ENCODED_RUSTFLAGS RUSTC_WRAPPER
export CARGO_TERM_COLOR=never CI=true CARGO_UNSTABLE_BUILD_STD=std,panic_abort CARGO_UNSTABLE_TRIM_PATHS=true
export CARGO_PROFILE_RELEASE_TRIM_PATHS=all CARGO_PROFILE_WASM_CORE_TRIM_PATHS=all CONST_RANDOM_SEED=ifc-lite-reproducible-wasm
o=$(mktemp -d); trap 'rm -rf "$o"' EXIT
rustup run nightly-2025-11-15 wasm-pack build rust/wasm-bindings --target web --out-dir "$o" --out-name ifc-lite --profile wasm-core --no-opt --no-default-features --features core,console_error_panic_hook
echo "RESULT size of $(git rev-parse HEAD^) on $(hostname): $(stat -c %s "$o/ifc-lite_bg.wasm") bytes, sha256 $(sha256sum "$o/ifc-lite_bg.wasm" | cut -c1-16)"
