export EXTRA='cargo test -p ifc-lite-export --test step_log_type_owned_quantities_15104;cargo test -p ifc-lite-export --test step_log_kept_set_global_id_12616;cargo test -p ifc-lite-export --test step_log_parity;cargo test -p ifc-lite-export --test issue_14918_quantity_in_deleted_set;cargo test -p ifc-lite-export --test step_log_multi_set;cargo test -p ifc-lite-export --test positional_read_ratchet;cargo test -p ifc-lite-geometry --lib math::tol_tests::;cargo test -p ifc-lite-geometry --lib inline_epsilon_literals_only_go_down;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-geometry --lib -- -D warnings && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm -- -D warnings;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs;git checkout -q -f --detach 8b9be8b6524bc290cf9894f7e0e6c747efe7bfb5 && git rev-parse HEAD;cargo clippy --workspace --all-targets -- -D warnings;cargo test -p ifc-lite-export --lib;cargo test -p ifc-lite-export --test positional_read_ratchet;cargo test -p ifc-lite-export --test step_log_multi_set;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet'
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export RED=1791eaf0df0907db5c395ec1e5286ea935ac011a
export REDCMDS='cargo test -p ifc-lite-export --test step_log_type_owned_quantities_15104 --no-fail-fast;cargo test -p ifc-lite-export --test step_log_kept_set_global_id_12616 --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" a9-15104r7 92691475e692c5f97479661490a7477c6ff10c1c rust 'ifc-lite-export'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

