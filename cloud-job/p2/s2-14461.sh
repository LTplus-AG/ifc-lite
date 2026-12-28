export EXTRA='cargo test -p ifc-lite-processing --test extrusion_survey_coordinates;cargo test -p ifc-lite-geometry --lib router::rtc_offset::sample_window::tests;cargo test -p ifc-lite-geometry --test issue_5684_lv95_local_geometry;cargo test -p ifc-lite-geometry --lib math::tol_tests::;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;INSTA_UPDATE=no cargo test -p ifc-lite-processing --test mesh_determinism;cargo test -p ifc-lite-geometry --test exact_predicate_determinism --test geometry_correctness_harness;cargo clippy --target wasm32-unknown-unknown -p ifc-lite-geometry --lib -- -D warnings && rustup target add wasm32-unknown-unknown && cargo clippy --target wasm32-unknown-unknown -p ifc-lite-wasm --all-targets --features retained-browser -- -D warnings;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=8e6e69d85d92c598d7246bce9e27b8f2ec6ad59a
export REDCMDS='cargo test -p ifc-lite-processing --test extrusion_survey_coordinates --no-fail-fast;cargo test -p ifc-lite-geometry --lib router::rtc_offset::sample_window::tests --no-fail-fast;cargo test -p ifc-lite-geometry --test issue_5684_lv95_local_geometry --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" s2-14461 2b9847e4a7d225f912b7549470e9e9dcd4f600da rust 'ifc-lite-geometry ifc-lite-processing'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

