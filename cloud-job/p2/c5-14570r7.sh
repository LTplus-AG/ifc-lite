export EXTRA='cargo test -p ifc-lite-geometry --test issue_14570_far_recess;cargo test -p ifc-lite-geometry --lib reveal_tests;cargo test -p ifc-lite-geometry --lib cut_cache;cargo test -p ifc-lite-processing --test cut_cache_copies;cargo test -p ifc-lite-geometry --lib math::tol_tests::;cargo test -p ifc-lite-geometry --lib inline_epsilon_literals_only_go_down;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;INSTA_UPDATE=no cargo test -p ifc-lite-processing --test mesh_determinism;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-geometry --lib -- -D warnings && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm -- -D warnings;cargo clippy --target wasm32-unknown-unknown -p ifc-lite-core -p ifc-lite-processing --lib -- -D warnings;node scripts/check-rust-api-surface.mjs;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 INSTA_UPDATE=no
export RED=fba7ff1402109517759cee6724868da5488eee66
export REDCMDS='cargo test -p ifc-lite-geometry --test issue_14570_far_recess --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" c5-14570r7 ce559262bfa1fe5e4dc8d5f3d6c4ee776a53d79e rust 'ifc-lite-geometry ifc-lite-processing'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

