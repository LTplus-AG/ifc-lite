export EXTRA='cargo test -p ifc-lite-geometry --test split_wall_recess --test split_wall_recess_tilted --no-fail-fast;cargo test -p ifc-lite-geometry --test split_wall_recess --test split_wall_recess_tilted --no-fail-fast --features csg_topology_gate;cargo test -p ifc-lite-geometry --test split_wall_recess --test split_wall_recess_tilted --no-fail-fast --features csg_manifold_gate;cargo test -p ifc-lite-geometry --test split_wall_recess --test split_wall_recess_tilted --no-fail-fast --features csg_manifold_gate,csg_topology_gate;cargo clippy -p ifc-lite-geometry --all-targets -- -D warnings;cargo clippy -p ifc-lite-geometry --all-targets --features csg_manifold_gate,csg_topology_gate -- -D warnings;cargo test -p ifc-lite-geometry --lib math::tol_tests::;cargo test -p ifc-lite-geometry --lib inline_epsilon_literals_only_go_down;cargo test -p ifc-lite-processing --test module_size_ratchet --test function_length_ratchet'
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 INSTA_UPDATE=no IFC_LITE_REQUIRE_FIXTURES=1
export RED=3616f85d816fb2422fd8390abc6d40a0bc61f4c4
export REDCMDS='cargo test -p ifc-lite-geometry --test split_wall_recess_tilted --features csg_manifold_gate --no-fail-fast'
bash "$(dirname "$0")/../cloud-run.sh" pr15554fix 19349290338df6a12b1cc922dd1d670877196246 rust 'ifc-lite-geometry'

C=$HOME/job/compact.txt; R=$HOME/job/clean.txt; A=$HOME/job/all.txt
{ grep -aE '^(STOP|HEAD)' $R | cut -c1-60
  grep -aE '^RESULT ' $R | sed -E 's/^RESULT ([^ ]+) exit=([0-9]+) [0-9]+ s/\1=\2/; s/\[[^]]*(cargo|node|npm|rustup)[^]]*\]//; s/Summary \[[^]]*\]//; s/test result.*//' | cut -c1-90
  grep -aE '^ *(FAIL|SIGABRT|SIGSEGV|TIMEOUT) +\[' $R $A | sed -E 's/.*\) +//' | sort -u | head -8 | sed 's/^/F /' | cut -c1-130
  grep -aE '^RED ' $R | awk '{n[$2]++; if(n[$2]<=2) print} END{for(k in n) print "REDCOUNT "k" "n[k]}' | cut -c1-110
  grep -aE -A2 '^error(\[E[0-9]+\])?:' $A | grep -aE '^error|-->' | grep -avE 'test failed|targets? failed|test run failed' | awk '!s[$0]++' | head -6 | cut -c1-130
} | head -c 1500 > $C

