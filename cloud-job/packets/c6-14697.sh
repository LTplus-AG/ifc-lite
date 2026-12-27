export EXTRA='cargo test -p ifc-lite-processing --test module_size_ratchet;node scripts/check-changesets.mjs'
export RED=06d008818acc14f8a028552c6c89b1acd57bb455
export REDCMDS='cargo test -p ifc-lite-geometry --test issue_14697_touching_openings_sheet --no-fail-fast'
exec bash "$(dirname "$0")/../cloud-run.sh" c6-14697 168f27406e77fbf8b1793de789cf8d1800264b61 rust ifc-lite-geometry
