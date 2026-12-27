export EXTRA='cargo test -p ifc-lite-processing --test module_size_ratchet;cargo test --release -p ifc-lite-geometry --test issue_15107_clothoid;cargo test -p ifc-lite-wasm alignment_lines;cargo test -p ifc-lite-processing --test mesh_determinism;node scripts/check-changesets.mjs'
export RED=20890a03eef59ab45db325fcbf372f389482ee4b
export REDCMDS='cargo test -p ifc-lite-geometry --test issue_15107_clothoid --no-fail-fast'
exec bash "$(dirname "$0")/../cloud-run.sh" a3-15107 a4ecb46f392f3b4d116d104781b1ab91a94084f8 rust ifc-lite-geometry
