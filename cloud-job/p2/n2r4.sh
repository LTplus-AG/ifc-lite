export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export EXTRA='cargo test -p ifc-lite-processing --lib material_layer_inherits_first_project_scale_when_later_units_are_absent_15025;cargo test -p ifc-lite-processing --test issue_15025_unreadable_project;cargo test -p ifc-lite-cache --test issue_15025_unreadable_project;cargo test -p ifc-lite-export --lib 15025;cargo test -p ifc-lite-server --bin ifc-lite-server 15025;cargo test -p ifc-lite-server --bin ifc-lite-server 15311;cargo test -p ifc-lite-geometry --lib math::tol_tests::;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-geometry --lib -- -D warnings && rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm --all-targets --features retained-browser -- -D warnings;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=2fa5da20228fd96eed4a16be42b30f7606d49ffc
export REDCMDS='cargo test -p ifc-lite-processing --lib material_layer_inherits_first_project_scale_when_later_units_are_absent_15025 --no-fail-fast;cargo test -p ifc-lite-processing --test issue_15025_unreadable_project --no-fail-fast;cargo test -p ifc-lite-cache --test issue_15025_unreadable_project --no-fail-fast;cargo test -p ifc-lite-export --lib 15025 --no-fail-fast;cargo test -p ifc-lite-server --bin ifc-lite-server 15025 --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" n2r4 ad02943cfc1dd8cf54ed6ddfe6753ec5bdc5343d rust 'ifc-lite-core ifc-lite-geometry ifc-lite-processing ifc-lite-export ifc-lite-cache ifc-lite-server'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

