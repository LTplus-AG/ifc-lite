#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
set -euo pipefail
cd "$(dirname "$0")"
cargo test --locked --lib
cargo build --locked --bin product-edit
cargo build --locked --target wasm32-unknown-unknown --lib --release
wasm-bindgen --target web --out-dir ../../apps/viewer/src/product-engine target/wasm32-unknown-unknown/release/product_edit.wasm
# The viewer source tree requires a license notice on generated bindings too.
for file in ../../apps/viewer/src/product-engine/product_edit{.js,.d.ts,_bg.wasm.d.ts}; do
  { printf '%s\n' '// SPDX-License-Identifier: MPL-2.0'; cat "$file"; } > "$file.tmp"
  mv "$file.tmp" "$file"
done
