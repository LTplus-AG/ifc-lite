export EXTRA='cargo test -p ifc-lite-geometry --lib operand_seam::;cargo test -p ifc-lite-geometry --test issue_14671_composite_join office_92642_stays_closed_through_the_opening -- --nocapture;cargo test -p ifc-lite-geometry --test issue_14671_composite_join;cargo test -p ifc-lite-geometry --features triangulation-alt --test issue_14671_composite_join;cargo test -p ifc-lite-geometry --lib gpu_parametric::tests;cargo test -p ifc-lite-geometry --features triangulation-alt --lib gpu_parametric::tests;cargo test -p ifc-lite-geometry --test triangulation_invariance;cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance;IFC_LITE_PRISM_CUT=0 cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance issue_129_mixed_bool2d_residual_preserves_established_topology;cargo test -p ifc-lite-geometry --lib math::tol_tests::;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;INSTA_UPDATE=no cargo test -p ifc-lite-processing --test mesh_determinism;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-geometry --lib -- -D warnings && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm -- -D warnings;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export RED=3ef9a343607165cc56041eb643c5c120d6600170
export REDCMDS='cargo test -p ifc-lite-geometry --test issue_14671_composite_join --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" n13r4 2d3093fcc0da91d8218afecdd6fae61dad12b132 rust 'ifc-lite-geometry ifc-lite-processing'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

