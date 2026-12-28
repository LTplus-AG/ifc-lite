export EXTRA='cargo test -p ifc-lite-geometry --lib instancing::rel_anchor;cargo test -p ifc-lite-geometry --lib instancing;cargo test -p ifc-lite-geometry --lib math::tol_tests::;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;INSTA_UPDATE=no cargo test -p ifc-lite-processing --test mesh_determinism;cargo test -p ifc-lite-geometry --test exact_predicate_determinism --test geometry_correctness_harness;cargo test -p ifc-lite-processing --lib processor::instancing::shared_helper_tests;cargo test -p ifc-lite-processing --test mirrored_instances_winding --test retained_geometry --no-fail-fast;cargo test -p ifc-lite-wasm --lib --no-fail-fast;cargo clippy --target wasm32-unknown-unknown -p ifc-lite-geometry --lib -- -D warnings && rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm --all-targets --features retained-browser -- -D warnings;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=b5e861181271a141241b7315907ad9928df57efa
export REDCMDS='cargo test -p ifc-lite-processing --test mirrored_instances_winding --no-fail-fast;cargo test -p ifc-lite-processing --test retained_geometry --no-fail-fast;cargo test -p ifc-lite-wasm --lib 14582 --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" a2-14582 55d6a36a1b5ac3dc1c32af9d9c67f7c76901f443 rust 'ifc-lite-geometry ifc-lite-processing ifc-lite-export'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

