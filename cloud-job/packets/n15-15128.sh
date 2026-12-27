export EXTRA='node scripts/check-changesets.mjs;env IFC_LITE_REQUIRE_FIXTURES=1 cargo test -p ifc-lite-geometry --features triangulation-alt --test triangulation_invariance'
export RED=cea00acf468a3d1a9480eb555d83a9e2d274cb63
export REDCMDS='cargo test -p ifc-lite-geometry --test issue_15128_sloped_slab_box_cut --no-fail-fast'
exec bash "$(dirname "$0")/../cloud-run.sh" n15-15128 8dc7434d62029e570b752953a522dbfbdb91fddc rust 'ifc-lite-geometry ifc-lite-processing'
