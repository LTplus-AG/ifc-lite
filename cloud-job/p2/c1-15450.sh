export EXTRA='cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=5c6868d4e17c2b936f4415a39cc1ab10474f44c4
export REDCMDS='cargo test -p ifc-lite-geometry --test issue_15450_mitre_through_face_diagonal --no-fail-fast;cargo test -p ifc-lite-geometry --lib single_cut_outcome --no-fail-fast;cargo test -p ifc-lite-geometry --lib ring_ops --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" c1-15450 8107cf80af0c1bf8ddd89853d152369e084a1eb9 rust ifc-lite-geometry

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C
