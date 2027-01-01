// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::kernel::arrangement::box_mesh;

const G: f64 = 1.0 / 65536.0;

fn align(cutter: &mut [Tri], host: &[Tri]) -> usize {
    super::align(cutter, host, &mut FxHashSet::default())
}

/// The distinct x coordinates of `mesh`, ascending.
fn xs(mesh: &[Tri]) -> Vec<f64> {
    let mut xs: Vec<f64> = mesh.iter().flatten().map(|p| p[0]).collect();
    xs.sort_unstable_by(f64::total_cmp);
    xs.dedup();
    xs
}

#[test]
fn a_face_within_the_band_moves_with_all_its_corners() {
    let host = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    let mut cutter = box_mesh([1.0, 1.0, 1.0], [4.0 - 7.0 * G, 2.0, 2.0]);
    let before = cutter.clone();

    assert!(align(&mut cutter, &host) > 0);

    for (new, old) in cutter.iter().flatten().zip(before.iter().flatten()) {
        let x = if old[0] == 1.0 { 1.0 } else { 4.0 };
        assert_eq!(*new, [x, old[1], old[2]]);
    }
}

#[test]
fn a_corner_of_two_flush_faces_reaches_both_planes() {
    let host = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    let mut cutter = box_mesh([1.0, 1.0, 1.0], [4.0 - 7.0 * G, 4.0 + 5.0 * G, 2.0]);

    align(&mut cutter, &host);

    assert_eq!(cutter, box_mesh([1.0, 1.0, 1.0], [4.0, 4.0, 2.0]));
}

#[test]
fn faces_beyond_the_band_or_already_on_a_plane_stay() {
    let host = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    for x in [4.0 - 9.0 * G, 4.0] {
        let mut cutter = box_mesh([1.0, 1.0, 1.0], [x, 2.0, 2.0]);
        let before = cutter.clone();
        assert_eq!(align(&mut cutter, &host), 0);
        assert_eq!(cutter, before);
    }
}

#[test]
fn two_coordinates_bound_for_one_plane_are_left_to_the_corner_rules() {
    let host = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    let mut cutter = box_mesh([4.0 - 3.0 * G, 1.0, 1.0], [4.0 + 3.0 * G, 2.0, 2.0]);

    assert_eq!(align(&mut cutter, &host), 0);

    assert_eq!(xs(&cutter), [4.0 - 3.0 * G, 4.0 + 3.0 * G]);
}

/// A closed prism over the convex `ring`, from z = `bottom` to z = `top`.
fn convex_prism(ring: &[[f64; 2]], bottom: f64, top: f64) -> Vec<Tri> {
    let at = |i: usize, z: f64| [ring[i][0], ring[i][1], z];
    let mut tris = Vec::new();
    for i in 1..ring.len() - 1 {
        tris.push([at(0, bottom), at(i + 1, bottom), at(i, bottom)]);
        tris.push([at(0, top), at(i, top), at(i + 1, top)]);
    }
    for i in 0..ring.len() {
        let j = (i + 1) % ring.len();
        tris.push([at(i, bottom), at(j, bottom), at(j, top)]);
        tris.push([at(i, bottom), at(j, top), at(i, top)]);
    }
    tris
}

/// Host and cutter share the chamfer x + y = 6 exactly. Moving the cutter's
/// right side onto x = 4 would take its corner (4 - 3G, 2 + 3G) off the
/// chamfer, so that side stays. The top moves along the chamfer and may go.
#[test]
fn a_face_whose_corner_lies_on_a_shared_chamfer_stays() {
    let host = convex_prism(&[[0.0, 0.0], [4.0, 0.0], [4.0, 2.0], [2.0, 4.0], [0.0, 4.0]], 0.0, 4.0);
    let ring = [[0.0, 0.0], [4.0 - 3.0 * G, 0.0], [4.0 - 3.0 * G, 2.0 + 3.0 * G], [2.0, 4.0], [0.0, 4.0]];
    let mut cutter = convex_prism(&ring, 1.0, 4.0 - 3.0 * G);

    assert!(align(&mut cutter, &host) > 0);

    assert_eq!(cutter, convex_prism(&ring, 1.0, 4.0));
}

#[test]
fn a_face_with_a_host_vertex_stays() {
    let mut host = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    let corner = [4.0 - 3.0 * G, 1.0, 1.0];
    host.push([corner, [5.0, 1.0, 1.5], [6.0, 2.0, 1.0]]);
    let mut cutter = box_mesh([1.0, 1.0, 1.0], [corner[0], 2.0, 2.0]);

    assert_eq!(align(&mut cutter, &host), 0);

    assert_eq!(xs(&cutter), [1.0, corner[0]]);
}

/// Snapping gives a coordinate just below zero as `-0.0`. The corner is the same
/// point as the host's, so the face stays, whichever of the two has the sign.
#[test]
fn a_face_with_a_host_vertex_stays_for_both_signs_of_zero() {
    assert_eq!(crate::kernel::mesh_bridge::snap(-1e-9).to_bits(), (-0.0_f64).to_bits());
    for (on_host, on_cutter) in [(0.0, 0.0), (0.0, -0.0), (-0.0, 0.0), (-0.0, -0.0)] {
        let mut host = box_mesh([0.0, -2.0, 0.0], [4.0, 4.0, 4.0]);
        let x = 4.0 - 3.0 * G;
        host.push([[x, on_host, 1.0], [5.0, 1.0, 1.5], [6.0, 2.0, 1.0]]);
        let mut cutter = box_mesh([1.0, on_cutter, 1.0], [x, 2.0, 2.0]);

        assert_eq!(align(&mut cutter, &host), 0, "host {on_host:?}, cutter {on_cutter:?}");
        assert_eq!(xs(&cutter), [1.0, x]);
    }
}

/// One corner of the cutter's right side is a grid step beside the others, so
/// only one of its two triangles is flat. Moving that one alone would fold the
/// side along its diagonal.
#[test]
fn a_flush_face_that_is_not_flat_stays_in_one_piece() {
    let host = box_mesh([0.0, 0.0, 0.0], [4.0, 4.0, 4.0]);
    let side = 4.0 - 3.0 * G;
    let (mut uneven, mut moved) = (0, 0);
    for corner in [[1.0, 1.0], [1.0, 2.0], [2.0, 1.0], [2.0, 2.0]] {
        let mut cutter = box_mesh([1.0, 1.0, 1.0], [side, 2.0, 2.0]);
        for p in cutter.iter_mut().flatten() {
            if *p == [side, corner[0], corner[1]] { p[0] = side + G; }
        }
        let before = cutter.clone();
        uneven += usize::from(before.iter().any(|t| t.iter().all(|p| p[0] == side)));
        moved += align(&mut cutter, &host);
        assert_eq!(cutter, before);
    }
    assert_eq!((uneven, moved), (2, 0), "two of the four corners leave one triangle flat");
}

// #14475 / #7292. ACED is flush, but AB crosses the host at x = 13L/20.
// Snapping A onto y = 0 would move that crossing all the way to x = L.
fn crossing_cutter() -> [Tri; 8] {
    let a = [3729.999755859375, -7.0 * G, 65.0];
    let b = [0.0, 13.0 * G, 65.0];
    let c = [0.0, -7.0 * G, 0.0];
    let d = [3500.0, -7.0 * G, 50.0];
    let e = [3600.0, -7.0 * G, 50.0];
    let f = [1000.0, 10.0, 60.0];
    [
        [a, b, c], [a, f, b], [a, c, d], [a, d, e],
        [a, e, f], [b, f, c], [c, e, d], [c, f, e],
    ]
}

#[test]
fn a_flush_face_cannot_move_a_closed_cutters_transversal_edge() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _element = budget::enter_element();
    let host = box_mesh([0.0; 3], [3750.0, 100.0, 3900.0]);
    let original = crossing_cutter();
    budget::begin();
    let edges = Edges::new(original.iter()).unwrap();
    assert!(edges.closed_edge_incidence());
    let [a, b, _] = original[0];
    assert!(edges.is_arris(&a, &b));

    let mut cutter = original;
    assert_eq!(align(&mut cutter, &host), 0);
    assert_eq!(cutter, original, "the veto must keep the entire ADE face together");
    super::super::promote_operand_onto_host_faces(&mut cutter, &host);
    assert!(!budget::tripped());
    for (before, after) in original.iter().flatten().zip(cutter.iter().flatten()) {
        if *before == a || *before == b {
            assert_eq!(before, after, "every copy of the crossing edge must stay put");
        }
    }
}

#[test]
fn a_crossing_outside_the_finite_host_does_not_block_the_flush_face() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _element = budget::enter_element();
    budget::begin();
    let host = box_mesh([5000.0, 0.0, 0.0], [8750.0, 100.0, 3900.0]);
    let mut cutter = crossing_cutter();
    assert!(align(&mut cutter, &host) > 0);
    assert!(cutter[3].iter().all(|p| p[1] == 0.0));
    assert!(!budget::tripped());
}

#[test]
fn exhausting_the_crossing_guard_leaves_the_original_operand_intact() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _element = budget::enter_element();
    let host = box_mesh([0.0; 3], [3750.0, 100.0, 3900.0]);
    let original = crossing_cutter();

    // Local crossing-work exhaustion conservatively vetoes and protects the
    // moving patch without tripping the opening-only incidence budget (#7024).
    budget::begin();
    let mut cutter = original;
    let mut protected = FxHashSet::default();
    assert_eq!(align_with_work_limit(&mut cutter, &host, &mut protected, 0), 0);
    assert!(!budget::tripped());
    assert!(!protected.is_empty());
    assert_eq!(cutter, original);

    // Opening-only incidence_work limits must never trip ordinary operand welds (#7024).
    budget::incidence_work::with_limit(0, || {
        let mut operand = original;
        assert_eq!(super::super::promote_operand_onto_host_faces(&mut operand, &host), 0);
        assert!(!budget::tripped());
        assert_eq!(operand, original);
    });

    // Exact-budget exhaustion aborts atomically and leaves the operand intact.
    let profile = budget::TestProfile::new();
    profile.set_cap(Some(1));
    budget::begin();
    let mut capped = original;
    assert_eq!(super::super::promote_operand_onto_host_faces(&mut capped, &host), 0);
    assert!(budget::tripped());
    assert_eq!(capped, original);
}

// #14475 / #7292. The host trims both ends of the ABC section. At x = 1000
// the trace would move from z = 100000/L to 65000/L even though neither
// the crossing on AB nor the on-plane corner C lies on a finite host face.
#[test]
fn a_host_patch_inside_the_section_protects_the_incident_facet() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _element = budget::enter_element();
    budget::begin();
    let host = box_mesh([500.0, 0.0, 0.0], [2000.0, 100.0, 3900.0]);
    let original = crossing_cutter();
    let [a, b, c] = original[0];
    let band = NearBand::from_operands(&original, &host);
    let patches: Vec<_> = host.iter().filter(|face| face.iter().all(|p| p[1] == 0.0)).collect();
    for &face in &patches {
        assert!(!exact_seg_touches_tri(a, b, face));
        assert!(!exact_seg_touches_tri(c, c, face));
    }
    assert!(patches.iter().any(|face| matches!(
        tri_tri_intersection_with_band(&original[0], face, &band),
        TriTri::Segment(_)
    )));

    let mut aligned = original;
    assert_eq!(align(&mut aligned, &host), 0);
    assert_eq!(aligned, original, "keep the entire ADE patch together");

    let mut promoted = original;
    super::super::promote_operand_onto_host_faces(&mut promoted, &host);
    assert!(!budget::tripped());
    assert_eq!(promoted[0], original[0], "ABC must retain its original section");
    for (before, after) in original.iter().flatten().zip(promoted.iter().flatten()) {
        if *before == a { assert_eq!(*after, a, "every incident facet must keep A"); }
    }
}

// A long cap diagonal crosses y = 0 well away from its corner. Sliding the
// diagonal along z = 65 leaves that planar cap's section fully covered.
#[test]
fn moving_a_planar_diagonal_along_the_section_keeps_the_weld() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _element = budget::enter_element();
    budget::begin();
    let host = box_mesh([0.0; 3], [3750.0, 100.0, 3900.0]);
    let mut cutter = box_mesh([100.0, -7.0 * G, 50.0], [3700.0, 1.0, 65.0]);
    let mut promoted = cutter.clone();
    assert!(align(&mut cutter, &host) > 0);
    assert_eq!(cutter, box_mesh([100.0, 0.0, 50.0], [3700.0, 1.0, 65.0]));
    super::super::promote_operand_onto_host_faces(&mut promoted, &host);
    assert!(!budget::tripped());
    assert_eq!(promoted, cutter);
}

// #14475 / #7292. An internal diagonal permits a handoff only if the adjacent
// finite triangles still cover the host. Neither example has a moving boundary
// edge whose original intersection lies on the finite host.
fn assert_prism_keeps_section(cutter: &[Tri], left: f64, right: f64) {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _element = budget::enter_element();
    budget::begin();
    let host = box_mesh([left, 0.0, 0.0], [right, 100.0, 3900.0]);
    assert!(Edges::new(cutter.iter()).unwrap().closed_edge_incidence());
    let mut aligned = cutter.to_vec();
    assert_eq!(align(&mut aligned, &host), 0);
    assert_eq!(aligned, cutter, "the proposed cap leaves a gap in the host section");
    let mut promoted = cutter.to_vec();
    super::super::promote_operand_onto_host_faces(&mut promoted, &host);
    assert!(!budget::tripped());
    assert_eq!(promoted, cutter, "corner promotion must respect the same veto");
}

#[test]
fn a_sheared_cap_cannot_retract_past_the_whole_host() {
    // The two old intervals meet at x=2600. The proposed cap starts at
    // x=3600, past the host, even though its extrapolated line is close.
    let mut cutter = convex_prism(&[
        [0.0, 13.0 * G], [3600.0, -7.0 * G], [4000.0, -7.0 * G], [4000.0, 1.0],
    ], 50.0, 65.0);
    for p in cutter.iter_mut().flatten() {
        p[2] += p[1];
    }
    assert_prism_keeps_section(&cutter, 2700.0, 3300.0);
}

#[test]
fn a_diagonal_does_not_extend_a_finite_pentagonal_cap() {
    // Fan from A. The exterior crossing at x=2050 retracts to x=1000.
    let cutter = convex_prism(&[
        [1000.0, -7.0 * G], [4000.0, 13.0 * G], [0.0, 1.0],
        [-500.0, 0.5], [950.0, -7.0 * G],
    ], 50.0, 65.0);
    assert_prism_keeps_section(&cutter, 1200.0, 1800.0);
}
