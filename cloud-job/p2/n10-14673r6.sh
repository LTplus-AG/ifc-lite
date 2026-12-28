export EXTRA='cargo test -p ifc-lite-export --test issue_14918_quantity_in_deleted_set --test step_log_units_14673 --test step_log_parity;cargo test -p ifc-lite-export --lib;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;cargo test -p ifc-lite-geometry --lib inline_epsilon_literals_only_go_down;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm --all-targets --features retained-browser -- -D warnings;CI=true pnpm install --frozen-lockfile --reporter=append-only >/dev/null && node scripts/fetch-prebuilt-wasm.mjs >/dev/null && pnpm test --filter=@ifc-lite/export --force;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export RED=8ed15a38cdd8f792f3dcf94295315bae860ad163
export REDCMDS='cargo test -p ifc-lite-export --test issue_14918_quantity_in_deleted_set unit_bearing_quantity_in_deleted_set_keeps_its_written_unit_14673 --no-fail-fast;cargo test -p ifc-lite-export --test step_log_units_14673 --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" n10-14673r6 a2a0fad05770551586acea8c1a43392886afa022 rust 'ifc-lite-export'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

