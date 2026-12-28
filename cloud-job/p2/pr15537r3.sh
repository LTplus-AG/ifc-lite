export EXTRA='cargo check --locked --workspace --lib;cargo check -p ifc-lite-geometry;cargo test -p ifc-lite-geometry issue_15022_;cargo test -p ifc-lite-geometry issue_15107_;IFC_LITE_REQUIRE_FIXTURES=1 cargo test -p ifc-lite-geometry --test issue_5327_viadotto_sectioned --test issue_7584_viadotto_course_profile;cargo test -p ifc-lite-geometry --lib math::tol_tests::;cargo test -p ifc-lite-geometry --lib inline_epsilon_literals_only_go_down;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;INSTA_UPDATE=no cargo test -p ifc-lite-processing --test mesh_determinism;rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-geometry --lib -- -D warnings && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm -- -D warnings;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export RED=7382229ccb3f99f1972e9c6ebbe933b4f21633a3
export REDCMDS=''
bash "$(dirname "$0")/../cloud-run.sh" pr15537r3 2cfa1e27305f76fc1f686391bfed720b20790901 rust 'ifc-lite-context ifc-lite-city-model ifc-lite-solar ifc-lite-imported-geometry ifc-lite-core ifc-lite-cache ifc-lite-diff ifc-lite-diff-wasm ifc-lite-rhino-wasm ifc-lite-geoparquet-wasm ifc-lite-semantic-wasm ifc-lite-render-optics-wasm ifc-lite-git ifc-lite-geometry ifc-lite-geometry-runtime ifc-lite-retained-native ifc-lite-processing ifc-lite-clash ifc-lite-ffi ifc-lite-export ifc-lite-wasm ifc-lite-landxml ifc-lite-ifcx-kernel ifc-lite-cloud-import ifc-lite-testkit ifc-lite-server '

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

