export EXTRA='cargo test -p ifc-lite-export --no-fail-fast --test step_log_kept_set_global_id_12616;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet;npm install --silent --ignore-scripts --prefix $HOME/dep @changesets/parse@1.1.0 mdast-util-from-markdown@2.0.3 && ln -sfn $HOME/dep/node_modules node_modules && node scripts/check-changesets.mjs'
export RED=dde172b46cb6a98775732d51b983f7364a4c42bb
export REDCMDS='cargo test -p ifc-lite-export --no-fail-fast --test step_log_type_owned_quantities_15104;cargo test -p ifc-lite-export --no-fail-fast --test step_log_kept_set_global_id_12616;cargo test -p ifc-lite-export --no-fail-fast --test step_log_parity'
bash "$(dirname "$0")/../cloud-run.sh" a9r5 27419579f6de8d8d0ff7defe2fca3d99e2d4536d rust 'ifc-lite-export'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

