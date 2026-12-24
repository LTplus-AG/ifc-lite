set -u
OLD=af0162c6e4d5166cd358dc55d3f402aa410f3dcb
G=rust/geometry/src; A=$G/processors/advanced_face; bad=0
export CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=line-tables-only CARGO_PROFILE_TEST_DEBUG=line-tables-only CARGO_TERM_COLOR=never
suite() { local n=$1; shift; "$@" > /tmp/r4s 2>&1; local rc=$?; [ $rc = 0 ] || { bad=1; grep -E -A12 '^error|panicked at|^test .* FAILED| FAIL ' /tmp/r4s | head -60; }
  echo "RESULT $n exit=$rc $(awk '/^test result/{p+=$4;f+=$6;i+=$8} END{print p" passed "f" failed "i" ignored"}' /tmp/r4s)"; }
red() { # label, test name, cargo arguments: the test must run and fail
  local l=$1 t=$2 got; shift 2; cargo test "$@" "$t" > /tmp/r4o 2>&1
  if grep -qE "^test .*$t.* FAILED" /tmp/r4o; then got=red; elif grep -qE "^test .*$t.* ok" /tmp/r4o; then got=GREEN; bad=1; else got=NOT-RUN; bad=1; tail -15 /tmp/r4o; fi
  echo "RESULT without $l: $t $got (must be red)"; }
back() { git checkout -q HEAD -- packages rust; }
suite clippy cargo clippy -p ifc-lite-geometry -p ifc-lite-processing -p ifc-lite-wasm --all-targets -- -D warnings
suite tests cargo test -p ifc-lite-geometry -p ifc-lite-processing -p ifc-lite-wasm --no-fail-fast
suite drawing-2d pnpm --filter @ifc-lite/drawing-2d test
git cat-file -e "$OLD^{commit}" 2>/dev/null || git fetch -q origin $OLD || exit 2
git checkout -q $OLD -- packages/drawing-2d/src/grid-symbols.ts
pnpm --filter @ifc-lite/drawing-2d test > /tmp/r4o 2>&1; rc=$?; [ $rc != 0 ] || bad=1
echo "RESULT without the course key: drawing-2d exit=$rc (must not be 0) $(grep -c 'different courses' /tmp/r4o) mentions"; back
git checkout -q $OLD -- $A/conics.rs
red "the signed sweep" a_short_arc_in_parameters_is_not_a_whole_turn_14574 -p ifc-lite-geometry --lib; back
git checkout -q $OLD -- $A/polyline.rs $A/curves/trimmed.rs
red "the point parameters" a_bspline_trimmed_by_parameters_alone_keeps_to_its_subspan_14574 -p ifc-lite-geometry --lib
red "the seam" a_closed_bspline_trimmed_at_its_seam_follows_the_sense_14574 -p ifc-lite-geometry --lib; back
sed -i 's/spend(left, rows.max(1))?;//' $G/grid_axis.rs
red "charging the rows" a_curve_refused_at_its_last_index_was_paid_for_and_is_not_read_again_14579 -p ifc-lite-geometry --lib; back
sed -i 's/if self.points_left == 0 || self.refused.contains(&curve)/if self.refused.contains(\&curve)/' $G/grid_axis.rs
red "the stop at zero" a_reader_without_budget_decodes_nothing_14579 -p ifc-lite-geometry --lib; back

P=rust/processing
perl -0pi -e 's/let origin = rel\s*\.transform_point.*?\.into\(\);/let origin = [0.0f64; 3];/s' $G/instancing/dont_bake.rs
git diff --quiet && { bad=1; echo "RESULT the origin edit did not apply"; }
red "the template origin" a_mirrored_template_far_from_its_twin_keeps_a_thin_part_14582 -p ifc-lite-processing --test mirrored_instances_winding; back
sed -i 's/partition(|(occ, _)| mirrors(&occ.world_transform) == side)/partition(|(occ, _)| mirrors(\&occ.world_transform) == side || true)/' $P/src/processor/instancing.rs
git diff --quiet && { bad=1; echo "RESULT the side edit did not apply"; }
red "a template per side" expanded_mirrored_copies_equal_their_flat_meshes_14582 -p ifc-lite-processing --test mirrored_instances_winding; back
sed -i 's/meta.is_some_and(|meta| meta.rep_identity == source.rep_identity)/meta.is_some()/' $P/src/retained_geometry.rs
git diff --quiet && { bad=1; echo "RESULT the template choice edit did not apply"; }
red "the template choice" a_product_with_both_sides_of_a_map_admits_each_copy_once_14582 -p ifc-lite-processing --test retained_geometry; back
sed -i 's/let side = (rep_id, ifc_lite_geometry::is_mirroring(&world));/let side = (rep_id, false);/' rust/wasm-bindings/src/api/unbounded_mesh.rs
git diff --quiet && { bad=1; echo "RESULT the tile edit did not apply"; }
red "a prototype per side" tiles_expand_mirrored_copies_to_their_flat_meshes_14582 -p ifc-lite-wasm --lib; back
exit $bad
