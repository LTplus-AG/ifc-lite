export EXTRA='cargo test -p ifc-lite-processing --test module_size_ratchet;node scripts/check-changesets.mjs'
export RED=88625b08a49671379bec0ad01569a4ff43018299
export REDCMDS='cargo test -p ifc-lite-geometry --test issue_15248_profiles --no-fail-fast;cargo test -p ifc-lite-core schema_gen --no-fail-fast'
exec bash "$(dirname "$0")/../cloud-run.sh" c5-15248 a47e8a54659f22b9ea622e4d430fee9ab9ef4497 rust 'ifc-lite-geometry ifc-lite-core'
