export EXTRA='cargo test -p ifc-lite-processing --test module_size_ratchet;node scripts/check-changesets.mjs'
export RED=e1e75fbeb09cea8757147a50816dd50dc68cc7e7
export REDCMDS='cargo test -p ifc-lite-geometry --lib flap_clip --no-fail-fast'
exec bash "$(dirname "$0")/../cloud-run.sh" n11-15466 925a95b1acf1ef379bfdde765f2f264085d056bc rust ifc-lite-geometry
