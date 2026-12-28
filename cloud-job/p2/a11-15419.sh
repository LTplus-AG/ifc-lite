export EXTRA='cargo test -p ifc-lite-geometry --lib 14572;cargo test -p ifc-lite-geometry --lib --features csg_topology_gate 14572;cargo test -p ifc-lite-geometry --lib --features csg_manifold_gate 14572;cargo test -p ifc-lite-geometry --lib --features csg_topology_gate,csg_manifold_gate 14572;cargo test -p ifc-lite-geometry --lib csg::open_host::tests::open_edge_comparison_follows_the_processor_length_unit_14572 -- --exact;cargo test -p ifc-lite-geometry --lib 7982;cargo test -p ifc-lite-geometry --lib 15111;cargo test -p ifc-lite-geometry --lib tol_tests;cargo test -p ifc-lite-geometry --test triangulation_invariance;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;cargo clippy -p ifc-lite-geometry --all-targets --features csg_topology_gate,csg_manifold_gate -- -D warnings;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm --all-targets --features retained-browser -- -D warnings;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=b0a9e323207029bc1b34b3779d304fbcfeb60ce2
export REDCMDS='cargo test -p ifc-lite-geometry --lib 14572 --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" a11-15419 01a683b084bacda94775af00bbde3879d708d467 rust 'ifc-lite-geometry'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

