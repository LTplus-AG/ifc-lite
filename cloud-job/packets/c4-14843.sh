export EXTRA='cargo test -p ifc-lite-processing --test module_size_ratchet;node scripts/check-changesets.mjs'
export RED=b7b716e010fcececf2bfa92db5b9dafaf48ae16f
export REDCMDS='cargo test -p ifc-lite-geometry --test issue_14569_turned_wall_openings --no-fail-fast;cargo test -p ifc-lite-geometry --test issue_14843_recess_depth --no-fail-fast;cargo test -p ifc-lite-geometry --lib stage_order --no-fail-fast'
exec bash "$(dirname "$0")/../cloud-run.sh" c4-14843 c43556108e5a2e36060b7eb0343469564e5ad44c rust ifc-lite-geometry
