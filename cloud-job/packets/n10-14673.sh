export EXTRA='cargo test -p ifc-lite-processing --test module_size_ratchet;node scripts/check-changesets.mjs'
export RED=db1536b965b15e5890faab39c2136fbb8a9b3fc4
export REDCMDS='cargo test -p ifc-lite-export --test step_log_units_14673 --no-fail-fast;cargo test -p ifc-lite-export --test step_log_parity --no-fail-fast'
exec bash "$(dirname "$0")/../cloud-run.sh" n10-14673 f785496aeb54bd8d032e4f48e97ed3978dd8a6d5 rust ifc-lite-export
