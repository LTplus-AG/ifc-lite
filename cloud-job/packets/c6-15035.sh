export EXTRA='node scripts/check-changesets.mjs'
export RED=049e83475929395f03efc6598055eddadbd483a3
export REDCMDS='cargo test -p ifc-lite-geometry --lib mesh_orient --no-fail-fast'
exec bash "$(dirname "$0")/../cloud-run.sh" c6-15035 9e7ed235cb3df00366190ff84ca86a42650573c8 rust 'ifc-lite-geometry ifc-lite-processing'
