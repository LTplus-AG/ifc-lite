export EXTRA='node scripts/check-changesets.mjs'
export RED=f60a0e172dfc40a440c7bf5ebd4c8e7a76b1a0c2
export REDCMDS='cargo test -p ifc-lite-processing --test issue_14762_beam --no-fail-fast'
exec bash "$(dirname "$0")/../cloud-run.sh" r1-14762 cdd97b47fcad64c27ac6de3dd145b53baac84143 rust 'ifc-lite-geometry ifc-lite-processing'
