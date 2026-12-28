export EXTRA='cargo test -p ifc-lite-geometry --lib math::tol_tests::inline_epsilon_literals_only_go_down -- --exact;cargo test -p ifc-lite-geometry --lib 14572;cargo test -p ifc-lite-geometry --lib --features csg_topology_gate 14572;cargo test -p ifc-lite-geometry --lib --features csg_manifold_gate 14572;cargo test -p ifc-lite-geometry --lib --features csg_topology_gate,csg_manifold_gate 14572;cargo test -p ifc-lite-geometry --lib 7982;cargo test -p ifc-lite-geometry --lib 15111;cargo test -p ifc-lite-processing --test turned_slab_work_limit_15111;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance;IFC_LITE_PRISM_CUT=0 cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance -- --exact issue_129_mixed_bool2d_residual_preserves_established_topology;cargo clippy -p ifc-lite-geometry --all-targets --features csg_topology_gate,csg_manifold_gate -- -D warnings;cargo clippy --target wasm32-unknown-unknown -p ifc-lite-geometry --all-targets -- -D warnings;INSTA_UPDATE=no cargo test -p ifc-lite-processing --test mesh_determinism;cargo test -p ifc-lite-geometry --test exact_predicate_determinism --test geometry_correctness_harness;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm --all-targets --features retained-browser -- -D warnings;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export RED=ef9c23d65f3528b601215703da6078bac50fdb70
export REDCMDS='cargo test -p ifc-lite-geometry --lib 14572 --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" a11r5-15419 60f86115b206272234e33acedda8f9a463cbf51f rust 'ifc-lite-geometry ifc-lite-processing'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

