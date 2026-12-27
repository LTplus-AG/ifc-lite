export EXTRA='cargo test -p ifc-lite-geometry --features csg_topology_gate,csg_manifold_gate;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=beeab2b1f5efbb134e970598c866cff0119a60b3
export REDCMDS='cargo test -p ifc-lite-geometry --test issue_14988_thin_rest_of_a_cut_in_metres --no-fail-fast;cargo test -p ifc-lite-geometry --test issue_14988_second_cut_is_charged --no-fail-fast;cargo test -p ifc-lite-geometry --test issue_821_difference_emptied_host --no-fail-fast;cargo test -p ifc-lite-geometry --lib emptiness_tests --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" a2-14988 630e050e486ba86edfe396607b1448988e340189 rust 'ifc-lite-geometry ifc-lite-processing'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C
