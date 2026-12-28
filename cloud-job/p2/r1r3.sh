export EXTRA='cargo test -p ifc-lite-geometry -p ifc-lite-processing issue_14762 -- --nocapture;cargo test -p ifc-lite-geometry -p ifc-lite-processing issue_14444_a_mitred_wall_stays_closed_after_its_opening_is_cut -- --nocapture;cargo test -p ifc-lite-geometry -p ifc-lite-processing issue_8051_office_thin_patch_retention_preserves_existing_hosts -- --nocapture;cargo test -p ifc-lite-geometry -p ifc-lite-processing reclose -- --nocapture;cargo test -p ifc-lite-geometry --lib tol_tests;cargo test -p ifc-lite-processing --test module_size_ratchet;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=550b57cdeb243e451fe832e7742ec762d21b986f
export REDCMDS='cargo test -p ifc-lite-geometry -p ifc-lite-processing issue_14762 --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" r1r3 8a905d6d40d3f8ebae768bfb60238702e55c1392 rust 'ifc-lite-geometry ifc-lite-processing'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

