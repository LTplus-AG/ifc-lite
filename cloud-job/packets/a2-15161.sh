export EXTRA='node scripts/check-changesets.mjs'
export RED=850c1853a31df6b9b84d9bb646a8376ec0f302bb
export REDCMDS='cargo test -p ifc-lite-geometry --test issue_15161_half_space_on_own_face --no-fail-fast;cargo test -p ifc-lite-geometry --test issue_821_difference_emptied_host --no-fail-fast'
exec bash "$(dirname "$0")/../cloud-run.sh" a2-15161 6b62e8514aafd393aa94f1823ab2b380fadd6103 rust 'ifc-lite-geometry ifc-lite-processing'
