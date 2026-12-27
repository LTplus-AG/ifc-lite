export EXTRA='cargo test -p ifc-lite-processing --test module_size_ratchet;cargo test -p ifc-lite-geometry --test issue_14671_composite_join --no-fail-fast --features triangulation-alt;cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance issue_8051;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=d3b5a487809477c97117bb50e086f01e63434022
export REDCMDS='cargo test -p ifc-lite-geometry --lib profile_generic::cap::predicate_tests --no-fail-fast;cargo test -p ifc-lite-geometry --test issue_14671_composite_join --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" n13-14671 998c0019b4cf8cc3938ba0d836ad0dbdcbcf4263 rust ifc-lite-geometry

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C
