// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::kernel::arrangement::cube_mesh;
use crate::kernel::mesh_bridge::tris_to_mesh;

#[test]
fn mesh_volume_of_a_closed_cube_is_correct() {
    let cube = tris_to_mesh(&cube_mesh(0.0, 2.0)); // side 2 → vol 8
    let v = mesh_volume(&cube);
    assert!((v - 8.0).abs() < 1.0e-9, "expected 8.0, got {v}");
}

/// The property that makes this the right function to expose (see the
/// fn's own doc, and `signed_volume::signed_volume6`'s doc for the
/// #198779 incident this reproduces the shape of): for an OPEN surface —
/// a mesh with an unresolved boundary, e.g. a zone piece carrying a
/// boundary sliver from the cut that produced it — the divergence sum
/// referenced to a FIXED point is translation-variant, so a world-origin
/// implementation reads a different (and for a far-from-origin operand,
/// wildly different) value depending only on where the model sits. The
/// AABB-centred reference this function actually uses co-moves with the
/// operand, so the reading must hold up to a bounded quantization noise
/// floor regardless of that translation. A world-origin implementation,
/// tested the same way, would NOT hold — this is the reproduction shape
/// for that class of implementation bug.
///
/// Deliberately NOT grid-aligned: an earlier version of this test used
/// integer cube corners and an offset that was an exact multiple of
/// `SNAP_GRID` (1/65536 m), which makes BOTH the f32 store and the
/// reconciliation snap in [`mesh_to_tris`] exact no-ops — so it could
/// only ever discriminate the AABB-centred-vs-world-origin reference
/// choice, never the quantization noise those two steps genuinely
/// introduce for a real-world placement (a caught house review finding:
/// "a test that can't fail" against the property it was named for). This
/// version uses off-grid corners and a non-multiple offset, so the snap
/// noise is real and the tolerance below is sized to it rather than to
/// bit-exactness — see the `..._is_not_bit_exact_across_a_non_grid_translation`
/// test for the proof that this specific loosening was necessary.
#[test]
fn mesh_volume_is_stable_far_from_the_world_origin_for_an_open_mesh() {
    let mut tris = cube_mesh(0.1, 2.3); // off-grid corners, side 2.2
    tris.pop(); // drop one triangle → open boundary (one missing face)
    let near = tris_to_mesh(&tris);
    let mut far = near.clone();
    for c in far.positions.as_chunks_mut::<3>().0 {
        c[0] += 10_000.1; // off-grid, far-from-origin offset
        c[1] += 10_000.1;
        c[2] += 10_000.1;
    }
    let v_near = mesh_volume(&near);
    let v_far = mesh_volume(&far);
    let drift = (v_near - v_far).abs();
    // Bound sized to the documented noise floor (surface_area * SNAP_GRID
    // plus f32 ulp at a 10 km offset), NOT to bit-exactness — see the doc
    // comment above and `mesh_volume`'s own doc. A world-origin
    // regression drifts by ~6.7e3 on this exact fixture shape (measured
    // separately, see PR #2260 review thread), thousands of times past
    // this bound, so the test still catches that class of bug.
    assert!(
        drift < 1.0e-2,
        "near={v_near} far={v_far} drift={drift} exceeds the documented \
         quantization noise floor for an AABB-centred reading"
    );
}

/// Proves the loosened tolerance above is load-bearing, not decorative:
/// re-run the exact same off-grid fixture at the OLD 1e-6 bit-exactness
/// bound the previous (grid-exact) test used, and watch it fail. This is
/// the RED half of the RED/GREEN pair — without the off-grid corners and
/// offset, this assertion would spuriously pass, which is exactly the
/// "test that can't fail" defect being fixed.
#[test]
fn mesh_volume_is_not_bit_exact_across_a_non_grid_translation() {
    let mut tris = cube_mesh(0.1, 2.3);
    tris.pop();
    let near = tris_to_mesh(&tris);
    let mut far = near.clone();
    for c in far.positions.as_chunks_mut::<3>().0 {
        c[0] += 10_000.1;
        c[1] += 10_000.1;
        c[2] += 10_000.1;
    }
    let drift = (mesh_volume(&near) - mesh_volume(&far)).abs();
    assert!(
        drift > 1.0e-6,
        "expected the off-grid translation to show measurable snap/f32 \
         drift (drift={drift}); if this now passes, mesh_to_tris's \
         quantization changed and the doc/tolerance above need revisiting"
    );
}
