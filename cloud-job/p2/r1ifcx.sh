export EXTRA='IFC_LITE_REPIN_GOLDEN=1 cargo test -p ifc-lite-export --features parquet-bos --test export_golden -- --exact ifcx;git diff rust/export/tests/golden/ifcx.json > $HOME/job/ifcx.diff && cp rust/export/tests/golden/ifcx.json $HOME/job/ifcx.json && git status --short rust/export/tests/golden;cargo test -p ifc-lite-export --features parquet-bos --test export_golden;git checkout -q -- rust/export/tests/golden/ifcx.json && git status --short | wc -l;cargo test -p ifc-lite-export --lib ifc5;cargo test -p ifc-lite-export --test spatial_walk_formats;cargo test -p ifc-lite-processing --test positional_read_ratchet;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-geometry --lib -- -D warnings && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm -- -D warnings;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export RED=4b8d8379e18ebf1911cb759c0094babfdbed3ea3
export REDCMDS='cargo test -p ifc-lite-export --lib ifc5 --no-fail-fast;cargo test -p ifc-lite-export --test spatial_walk_formats --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" r1ifcx 6bbca3007a848e28e957a3841fb22c6385f9236a rust 'ifc-lite-export'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

