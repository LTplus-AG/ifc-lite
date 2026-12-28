export EXTRA='cargo test -p ifc-lite-geometry --lib math::tol_tests::;cargo test -p ifc-lite-geometry --lib inline_epsilon_literals_only_go_down;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;INSTA_UPDATE=no cargo test -p ifc-lite-processing --test mesh_determinism;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-geometry --lib -- -D warnings && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm -- -D warnings;cargo clippy --target wasm32-unknown-unknown -p ifc-lite-core -p ifc-lite-processing --lib -- -D warnings;node scripts/check-rust-api-surface.mjs;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs;cargo test -p ifc-lite-wasm --lib;timeout 900 cargo test -p ifc-lite-server --bin ifc-lite-server'
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 INSTA_UPDATE=no
export RED=56e259b7cfd65114e18cedbc64beeb8cc338b550
export REDCMDS='cargo test -p ifc-lite-geometry --test issue_14634_units_in_shared_caches --no-fail-fast;git fetch -q origin 674dd3a576afc339a834a3734ad084cb037fa968 && git checkout -q --detach 674dd3a576afc339a834a3734ad084cb037fa968 && cargo test -p ifc-lite-core project_scopes --no-fail-fast;cargo test -p ifc-lite-geometry mapped_source_class --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" c6-14634r7l1 bbe55b6abf77e72e70975c69bd0333ef51402f5b rust 'ifc-lite-core ifc-lite-geometry ifc-lite-processing ifc-lite-cache ifc-lite-export'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

