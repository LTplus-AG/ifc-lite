export EXTRA='node scripts/check-changesets.mjs'
export RED=b38d2eab087570ad00c175733e6d6d7e7e49fd97
export REDCMDS='cargo test -p ifc-lite-geometry --test issue_14855_slightly_turned_recess --no-fail-fast'
exec bash "$(dirname "$0")/../cloud-run.sh" r1-14855 735485cc08fc3e860daf6a81550914b34fd8e287 rust 'ifc-lite-geometry ifc-lite-processing'
