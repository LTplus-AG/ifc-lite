export EXTRA='cargo test -p ifc-lite-geometry --test mitred_steel_section -- --nocapture;cargo test -p ifc-lite-geometry --lib kernel::plane_weld::flush_faces::tests;cargo test -p ifc-lite-geometry --lib tol_tests;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;cargo clippy --target wasm32-unknown-unknown -p ifc-lite-geometry --lib -- -D warnings;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm --all-targets --features retained-browser -- -D warnings;cargo test -p ifc-lite-geometry --test exact_predicate_determinism --test geometry_correctness_harness;cargo test -p ifc-lite-export --test export_golden;cargo test -p ifc-lite-processing --test mesh_determinism;cargo test -p ifc-lite-geometry --test wasm32_op_parity -- --nocapture;rustup target add wasm32-wasip1 && (command -v wasmtime || cargo install --locked wasmtime-cli) && CARGO_TARGET_WASM32_WASIP1_RUNNER=wasmtime cargo test -p ifc-lite-geometry --target wasm32-wasip1 --test wasm32_op_parity -- --nocapture;(command -v wasm-pack || cargo install --locked wasm-pack) && wasm-pack test --node rust/wasm-bindings --test wasm32_op_parity;wasm-pack test --node rust/wasm-bindings --test mesh_determinism;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=394d37835d8d5015ec667591cbc144a216ab1bd9
export REDCMDS='cargo test -p ifc-lite-geometry --test mitred_steel_section -- --nocapture;cargo test -p ifc-lite-geometry --test mitred_steel_section -- --nocapture 2>&1 | grep -F "the cut is closed"'
bash "$(dirname "$0")/../cloud-run.sh" c6-14475 e80edf1cd3bea01469a84b3374d65af355ed6242 rust 'ifc-lite-geometry'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

