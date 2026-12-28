export EXTRA='cargo test -p ifc-lite-export --test issue_15065_withheld_references;cargo test -p ifc-lite-export --test merged_unit_verdict_parity -- merged_unit_verdict_parity_vectors --exact;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;cargo test -p ifc-lite-geometry --lib math::tol_tests::inline_epsilon_literals_only_go_down -- --exact;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
export RED=0193cf98ac3f98f1f433e068dc171cdaf3bfbc3c
export REDCMDS='cargo test -p ifc-lite-export --test issue_15065_withheld_references --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" a14-15560 3863017c02921f9d3c6158cbd0c3873689b8fa3e rust 'ifc-lite-export'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

