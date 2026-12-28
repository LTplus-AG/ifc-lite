export EXTRA='cargo test -p ifc-lite-geometry --lib math::tol_tests::;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;INSTA_UPDATE=no cargo test -p ifc-lite-processing --test mesh_determinism;cargo test -p ifc-lite-processing --lib 15456;cargo test -p ifc-lite-processing --test m9_canonical_candidates;cargo test -p ifc-lite-wasm --lib 15456;cargo test -p ifc-lite-server data_model_cache_key;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm --all-targets --features retained-browser -- -D warnings;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=b8d2758794be0e15dc8c57fa229a849285f5b406
export REDCMDS='cargo test -p ifc-lite-processing --lib 15456 --no-fail-fast;cargo test -p ifc-lite-processing --test m9_canonical_candidates --no-fail-fast;cargo test -p ifc-lite-server data_model_cache_key --no-fail-fast;cargo test -p ifc-lite-server issue_6034_data_model_variants --no-fail-fast;cargo test -p ifc-lite-server issue_15311_unit_payload_cache_keys --no-fail-fast;cargo test -p ifc-lite-wasm --lib 15456 --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" s1-15456 e6ef5c6ef2b6c5fbcc6caf14effcf9eb07404cd8 rust 'ifc-lite-core ifc-lite-geometry ifc-lite-processing ifc-lite-export ifc-lite-cache ifc-lite-server ifc-lite-wasm'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

