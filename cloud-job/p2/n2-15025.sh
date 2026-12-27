export EXTRA='npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=44453a9749736542cd7913d9855a23a4a5d8c9ed
export REDCMDS='cargo test -p ifc-lite-processing --test issue_15025_unreadable_project --no-fail-fast;cargo test -p ifc-lite-cache --test issue_15025_unreadable_project --no-fail-fast;cargo test -p ifc-lite-export --lib 15025 --no-fail-fast;cargo test -p ifc-lite-server --bin ifc-lite-server 15025 --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" n2-15025 07dd8e6196158b051f480cf5dfc0730df388ace5 rust 'ifc-lite-core ifc-lite-geometry ifc-lite-processing ifc-lite-export ifc-lite-cache ifc-lite-server'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C
