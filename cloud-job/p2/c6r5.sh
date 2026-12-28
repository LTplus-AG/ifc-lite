export EXTRA='cargo test -p ifc-lite-geometry issue_14697 -- --nocapture;cargo test -p ifc-lite-geometry --lib tol_tests;cargo test -p ifc-lite-geometry determinism -- --nocapture;cargo test -p ifc-lite-processing --test module_size_ratchet;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=8451fc10c70d62902191aec89bc45a1369b5c72c
export REDCMDS='cargo test -p ifc-lite-geometry issue_14697 --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" c6r5 25eba752924acdfb648f90a7216dc028e4a3239d rust 'ifc-lite-geometry'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

