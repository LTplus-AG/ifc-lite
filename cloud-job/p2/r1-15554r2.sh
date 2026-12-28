export EXTRA='cargo test -p ifc-lite-geometry --lib router::voids::closed_cut::tests::split_cavity_obeys_the_quality_floor_14853 -- --exact;cargo test -p ifc-lite-geometry --lib closed_cut;cargo test -p ifc-lite-geometry --test split_wall_recess_tilted --test issue_14149_budget_spent_by_a_miss;cargo test -p ifc-lite-geometry --lib inline_epsilon_literals_only_go_down;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;INSTA_UPDATE=no cargo test -p ifc-lite-processing --test mesh_determinism;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm --all-targets --features retained-browser -- -D warnings;cargo clippy --target wasm32-unknown-unknown -p ifc-lite-geometry --all-targets -- -D warnings;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export RED=35f04b9b2c7400702b96674a2ff4de3e045806bf
export REDCMDS='cargo test -p ifc-lite-geometry --lib router::voids::closed_cut::tests::split_cavity_obeys_the_quality_floor_14853 --no-fail-fast -- --exact'
bash "$(dirname "$0")/../cloud-run.sh" r1-15554r2 8859c86a9bf83921beabbb80be507560fbb60938 rust 'ifc-lite-geometry ifc-lite-processing ifc-lite-export ifc-lite-ffi ifc-lite-server'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

