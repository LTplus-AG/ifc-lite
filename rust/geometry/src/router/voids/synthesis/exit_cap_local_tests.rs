// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::router::GeometryRouter;
use crate::{Mesh, Vector3};

#[test]
fn remote_floor_does_not_shorten_a_new_blind_recess() {
    for inward in [false, true] {
        let mut host =
            GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(4.0, 2.0, 2.0));
        host.merge(&GeometryRouter::make_box_mesh(
            Point3::new(10.0, 0.0, 0.2),
            Point3::new(12.0, 2.0, 0.4),
        ));
        if inward {
            for t in host.indices.chunks_exact_mut(3) {
                t.swap(1, 2);
            }
        }
        let cutter =
            GeometryRouter::make_box_mesh(Point3::new(1.0, 0.5, 0.2), Point3::new(2.0, 1.5, 1.5));
        let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, Vector3::z());
        assert_eq!(
            out.positions, cutter.positions,
            "a remote floor must not raise the authored recess floor"
        );
    }
}

/// #14980: a neighbouring floor lies in the frame box at 45 degrees,
/// but there is still a 200 mm web between the pockets.
#[test]
fn turned_pocket_only_pulls_in_at_its_own_jamb_14980() {
    let turned = |x: f64, width: f64, z: f64, top: f64| {
        let mut mesh = GeometryRouter::make_box_mesh(
            Point3::new(x - width, -width, z),
            Point3::new(x + width, width, top),
        );
        let angle = std::f64::consts::FRAC_PI_4;
        let turn = nalgebra::Rotation3::from_axis_angle(&Vector3::z_axis(), angle);
        crate::extrusion::apply_transform(&mut mesh, &turn.to_homogeneous());
        mesh
    };
    let tool = turned(0.7, 0.25, -0.15, 0.05);
    for (level, expected) in [(0.0, -0.15), (-0.15, -0.149)] {
        let mut host = turned(0.7, 0.35, -0.4, level);
        host.merge(&turned(0.0, 0.25, -0.4, -0.15));
        let cut = GeometryRouter::extend_opening_mesh_through_host(&tool, &host, Vector3::z());
        assert!((cut.bounds().0.z - expected).abs() < 1.0e-6, "{level}");
    }
}

#[test]
fn finite_contact_includes_crossing_triangles_without_inside_vertices() {
    let cutter =
        GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(1.0, 1.0, 1.0));
    let frame = CutterFrame::new(&cutter, Vector3::z()).unwrap();
    assert!(overlaps(
        &frame,
        [
            Point3::new(-2.0, 0.5, 0.0),
            Point3::new(3.0, 0.5, 0.0),
            Point3::new(0.5, 3.0, 0.0)
        ]
    ));
    assert!(!overlaps(
        &frame,
        [
            Point3::new(-2.0, 0.5, 0.0),
            Point3::new(0.5, 3.0, 0.0),
            Point3::new(-2.0, 3.0, 0.0)
        ]
    ));
}

#[test]
fn finite_contact_keeps_boundary_and_uncertain_arithmetic() {
    let cutter =
        GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(1.0, 1.0, 1.0));
    let frame = CutterFrame::new(&cutter, Vector3::z()).unwrap();
    assert!(overlaps(
        &frame,
        [
            Point3::new(1.0, 0.0, 0.0),
            Point3::new(2.0, 0.0, 0.0),
            Point3::new(1.0, 1.0, 0.0)
        ]
    ));
    assert!(overlaps(
        &frame,
        [
            Point3::new(f64::NAN, 0.0, 0.0),
            Point3::new(2.0, 0.0, 0.0),
            Point3::new(1.0, 1.0, 0.0)
        ]
    ));
}

/// A 12 mm sheet and a cutter that enters from outside and stops 0.8 mm short
/// of the far face.
fn sheet_and_blind_cutter() -> (Mesh, Mesh) {
    let sheet = GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(3.0, 3.0, 0.012));
    let cutter = GeometryRouter::make_box_mesh(Point3::new(1.0, 1.0, -0.01), Point3::new(2.0, 2.0, 0.0112));
    (sheet, cutter)
}

/// #10318. The far face is inside the cap band, so the cap qualifies. It was
/// pushed through the skin, which read empty 4 mm out. With the skin seen and nothing
/// else told apart, it was pulled in a millimetre as a jamb instead.
#[test]
fn a_blind_end_behind_a_thin_skin_stays_where_authored() {
    let (sheet, cutter) = sheet_and_blind_cutter();
    let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &sheet, Vector3::z());
    assert_eq!(out.positions, cutter.positions);
}

/// #10318. The same cutter over a host that already carries the recess: the cap rests
/// on the floor of that void, so it is a jamb and is pulled inside the void.
#[test]
fn a_cap_resting_on_the_floor_of_an_existing_void_is_pulled_in() {
    let (_, cutter) = sheet_and_blind_cutter();
    let skin = GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0112), Point3::new(3.0, 3.0, 0.012));
    let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &skin, Vector3::z());
    let top = out.positions.chunks_exact(3).map(|p| p[2]).fold(f32::MIN, f32::max);
    assert!((f64::from(top) - 0.0102).abs() < 1.0e-6, "cap at {top}, expected 1 mm inside the void");
}

#[test]
fn contact_is_on_within_the_flush_band_and_band_beyond_it() {
    // The cutter's far cap is at z = 0.0112.
    let (_, cutter) = sheet_and_blind_cutter();
    let frame = CutterFrame::new(&cutter, Vector3::z()).unwrap();
    let band = flush_band(&frame);
    let facet = |x: f64, z: [f64; 3]| [Point3::new(x, 0.0, z[0]), Point3::new(x + 3.0, 0.0, z[1]), Point3::new(x, 3.0, z[2])];
    assert_eq!(contact(&frame, facet(0.0, [0.01125; 3]), 0.0112, band), Contact::On);
    assert_eq!(contact(&frame, facet(0.0, [0.012; 3]), 0.0112, band), Contact::Band);
    assert_eq!(contact(&frame, facet(10.0, [0.0112; 3]), 0.0112, band), Contact::Clear);
    // The footprint is [1, 2] x [1, 2]. A tilted facet that touches the cap
    // only at a vertex beside it is 0.4 mm off or more over the footprint:
    // not on the cap, whichever vertex is listed first (#10318 review).
    let [a, b, c] = facet(0.0, [0.0112, 0.0118, 0.0118]);
    for order in [[a, b, c], [b, c, a], [c, a, b], [a, c, b]] {
        assert_eq!(contact(&frame, order, 0.0112, band), Contact::Band);
    }
    // One that crosses the cap plane over the footprint is on it, though each
    // of its vertices is 0.6 mm off or beside the footprint.
    assert_eq!(contact(&frame, facet(0.0, [0.0106, 0.0112, 0.0112]), 0.0112, band), Contact::On);
    // A small tilted facet 0.4 mm off or more is read on its own points, not
    // where its plane would reach the cap beyond its third edge.
    let small = [Point3::new(1.0, 1.0, 0.012), Point3::new(1.01, 1.0, 0.0116), Point3::new(1.0, 1.01, 0.0116)];
    assert_eq!(contact(&frame, small, 0.0112, band), Contact::Band);
    // A facet that only reaches the 1 mm pad around the footprint is counted
    // as before, in the band, but is never on the cap: not even at its depth.
    let rim = |z: f64| [Point3::new(2.0005, 1.0, z), Point3::new(3.0, 1.0, z), Point3::new(2.0005, 2.0, z)];
    assert_eq!(contact(&frame, rim(0.0112), 0.0112, band), Contact::Band);
    assert_eq!(contact(&frame, rim(0.012), 0.0112, band), Contact::Band);
    // A wall through the footprint, or along its rim, crosses the cap plane
    // there, so it is on it. A vertex that is not a number keeps the pull-in.
    for x in [1.5, 1.0] {
        let wall = [Point3::new(x, 0.0, 0.0), Point3::new(x, 3.0, 0.0), Point3::new(x, 0.0, 1.0)];
        assert_eq!(contact(&frame, wall, 0.0112, band), Contact::On);
    }
    let mut broken = facet(0.0, [0.012; 3]);
    broken[0].z = f64::NAN;
    assert_eq!(contact(&frame, broken, 0.0112, band), Contact::On);
    // Also where the rest of the facet lies beside the footprint.
    let mut beside_broken = rim(0.012);
    beside_broken[1].x = f64::NAN;
    assert_eq!(contact(&frame, beside_broken, 0.0112, band), Contact::On);
    // 1 km out the f32 floor is 0.4 mm, so 0.3 mm is still on the cap.
    let far_cutter = GeometryRouter::make_box_mesh(Point3::new(999.0, 0.0, 0.0), Point3::new(1004.0, 4.0, 1.0));
    let far_frame = CutterFrame::new(&far_cutter, Vector3::z()).unwrap();
    assert_eq!(contact(&far_frame, facet(1000.0, [1.0003; 3]), 1.0, flush_band(&far_frame)), Contact::On);
}

/// The flush band is read where the cutter's coordinates are largest. On a
/// frame turned 45 degrees about +z, the frame box's `lo` and `hi` corners both
/// sit ~707 m out, while the corner mixing `lo` across with `hi` along the
/// depth sits ~1414 m out: reading two corners halved the band there.
#[test]
fn flush_band_is_read_at_the_farthest_corner_of_a_turned_frame() {
    let s = std::f64::consts::FRAC_1_SQRT_2;
    let depth = Vector3::new(s, s, 0.0);
    // Probe the frame's axes, then lay a box out on them.
    let probe = GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(1.0, 1.0, 1.0));
    let axes = CutterFrame::new(&probe, depth).unwrap().frame;
    let at = |u: f64, v: f64, d: f64| Point3::from(axes.cross_a * u + axes.cross_b * v + axes.depth * d);
    let corners = [(-1000.0, 0.0, 0.0), (0.0, 1.0, 1000.0)];
    let mut cutter = Mesh::new();
    let n = Vector3::new(0.0, 0.0, 1.0);
    let mut farthest = 0.0_f64;
    for i in 0..8 {
        let pick = |k: usize, lo: f64, hi: f64| if i >> k & 1 == 0 { lo } else { hi };
        let [lo, hi] = corners;
        let p = at(pick(0, lo.0, hi.0), pick(1, lo.1, hi.1), pick(2, lo.2, hi.2));
        farthest = farthest.max(p.coords.amax());
        cutter.add_vertex(p, n);
    }
    for t in [[0, 1, 2], [1, 3, 2], [4, 6, 5], [5, 6, 7]] {
        cutter.add_triangle(t[0], t[1], t[2]);
    }
    let frame = CutterFrame::new(&cutter, depth).unwrap();
    assert!(farthest > 1400.0, "premise: a mixed corner is {farthest} m out");
    let expected = flush_band_at(farthest);
    let band = flush_band(&frame);
    assert!((band - expected).abs() <= 1.0e-3 * expected, "flush band {band}, expected {expected}");
}

/// #14571: a recess floor lying on the plane where three touching wall bodies
/// meet (core + two split finish slabs across the footprint) has opposite-facing
/// host faces over the same area and must not be pulled 1 mm short of the core.
#[test]
fn touching_three_body_recess_floor_is_not_pulled_in_14571() {
    let mut host =
        GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(4.0, 3.0, 0.2));
    host.merge(&GeometryRouter::make_box_mesh(
        Point3::new(0.0, 0.0, 0.2),
        Point3::new(1.5, 3.0, 0.212),
    ));
    host.merge(&GeometryRouter::make_box_mesh(
        Point3::new(1.5, 0.0, 0.2),
        Point3::new(4.0, 3.0, 0.212),
    ));
    let cutter =
        GeometryRouter::make_box_mesh(Point3::new(1.0, 1.0, 0.2), Point3::new(2.0, 2.0, 0.212));
    let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, Vector3::z());
    let floor = out.positions.chunks_exact(3).map(|p| p[2]).fold(f32::MAX, f32::min);
    assert!(
        (f64::from(floor) - 0.2).abs() < 1.0e-6,
        "recess floor at {floor}, expected full depth 0.2 (not pulled 1 mm into finish)"
    );
}

/// #14571 audit guards: a genuine one-sided jamb — whether accompanied by a
/// degenerate zero-area triangle on the cap, a tiny one-sided sliver smaller
/// than the cancellation slack, or an unbalanced multi-body partial cover —
/// must keep its jamb pull-in.
#[test]
fn one_sided_jamb_and_partial_touch_still_pull_in_14571() {
    let cutter =
        GeometryRouter::make_box_mesh(Point3::new(1.0, 1.0, 0.2), Point3::new(2.0, 2.0, 0.212));

    // 1. One-sided jamb with an added degenerate triangle on the cap plane.
    let mut degen_host =
        GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(4.0, 3.0, 0.2));
    let base = (degen_host.positions.len() / 3) as u32;
    let n = Vector3::new(0.0, 0.0, 1.0);
    degen_host.add_vertex(Point3::new(1.2, 1.2, 0.2), n);
    degen_host.add_vertex(Point3::new(1.5, 1.2, 0.2), n);
    degen_host.add_vertex(Point3::new(1.8, 1.2, 0.2), n);
    degen_host.add_triangle(base, base + 1, base + 2);
    let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &degen_host, Vector3::z());
    let floor = out.positions.chunks_exact(3).map(|p| p[2]).fold(f32::MAX, f32::min);
    assert!(
        (f64::from(floor) - 0.201).abs() < 1.0e-5,
        "one-sided jamb + degenerate tri at {floor}, expected 1 mm pull-in to 0.201"
    );

    // 2. Tiny one-sided sliver on the cap plane (area ~1e-6 m² < slack) over
    // solid host material 2 mm behind the cap (inside `probe_offset` = 4 mm,
    // outside `cap_band` = 1 mm): no opposite-facing face exists, so
    // `between_solids` must not treat it as balanced.
    let mut sliver_host =
        GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(4.0, 3.0, 0.198));
    sliver_host.merge(&GeometryRouter::make_box_mesh(
        Point3::new(1.0, 1.0, 0.198),
        Point3::new(1.000001, 2.0, 0.2),
    ));
    let out =
        GeometryRouter::extend_opening_mesh_through_host(&cutter, &sliver_host, Vector3::z());
    let floor = out.positions.chunks_exact(3).map(|p| p[2]).fold(f32::MAX, f32::min);
    assert!(
        (f64::from(floor) - 0.201).abs() < 1.0e-5,
        "tiny one-sided jamb sliver at {floor}, expected 1 mm pull-in to 0.201"
    );

    // 3. Unbalanced multi-body partial cover (two split slabs covering only
    // x <= 1.5 of the [1.0, 2.0] footprint): neither `paired_exact_jambs` nor
    // `between_solids` rescues it, so the cap stays a jamb.
    let mut partial_host =
        GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(4.0, 3.0, 0.2));
    partial_host.merge(&GeometryRouter::make_box_mesh(
        Point3::new(0.0, 0.0, 0.2),
        Point3::new(1.25, 3.0, 0.212),
    ));
    partial_host.merge(&GeometryRouter::make_box_mesh(
        Point3::new(1.25, 0.0, 0.2),
        Point3::new(1.5, 3.0, 0.212),
    ));
    let out =
        GeometryRouter::extend_opening_mesh_through_host(&cutter, &partial_host, Vector3::z());
    let floor = out.positions.chunks_exact(3).map(|p| p[2]).fold(f32::MAX, f32::min);
    assert!(
        (f64::from(floor) - 0.201).abs() < 1.0e-5,
        "unbalanced partial multi-body cover at {floor}, expected 1 mm pull-in to 0.201"
    );

    // 4. Disjoint opposite-facing faces with identical total area (0.375 m²)
    // and identical centroid (1.5, 1.5) over the [1, 2]² cutter footprint:
    // core x in [1.3125, 1.6875] ending at z = 0.2, two strips x in [1, 1.1875]
    // and [1.8125, 2] starting at z = 0.2. Because the faces do not cover the
    // same 2D region, the real jamb on the core must stay pulled in.
    let mut disjoint_host = GeometryRouter::make_box_mesh(
        Point3::new(1.3125, 1.0, 0.0),
        Point3::new(1.6875, 2.0, 0.2),
    );
    disjoint_host.merge(&GeometryRouter::make_box_mesh(
        Point3::new(1.0, 1.0, 0.2),
        Point3::new(1.1875, 2.0, 0.212),
    ));
    disjoint_host.merge(&GeometryRouter::make_box_mesh(
        Point3::new(1.8125, 1.0, 0.2),
        Point3::new(2.0, 2.0, 0.212),
    ));
    let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &disjoint_host, Vector3::z());
    let floor = out.positions.chunks_exact(3).map(|p| p[2]).fold(f32::MAX, f32::min);
    assert!(
        (f64::from(floor) - 0.201).abs() < 1.0e-5,
        "disjoint equal-area/centroid faces at {floor}, expected 1 mm pull-in to 0.201"
    );

    // 5. Separate isolated 10 mm × 10 mm one-sided jamb (`[1.495, 1.505]²`,
    // area 1e-4 m²) under the probe, 245 mm away from a paired `[1, 1.25] ×
    // [1, 2]` patch (area 0.25 m²): local coverage within `flush_band` must
    // reject the unmatched post and keep the 1 mm pull-in.
    let mut isolated_post_host =
        GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(3.0, 3.0, 0.198));
    isolated_post_host.merge(&GeometryRouter::make_box_mesh(
        Point3::new(1.0, 1.0, 0.198),
        Point3::new(1.25, 2.0, 0.2),
    ));
    isolated_post_host.merge(&GeometryRouter::make_box_mesh(
        Point3::new(1.0, 1.0, 0.2),
        Point3::new(1.25, 2.0, 0.212),
    ));
    isolated_post_host.merge(&GeometryRouter::make_box_mesh(
        Point3::new(1.495, 1.495, 0.198),
        Point3::new(1.505, 1.505, 0.2),
    ));
    let out = GeometryRouter::extend_opening_mesh_through_host(
        &cutter,
        &isolated_post_host,
        Vector3::z(),
    );
    let floor = out.positions.chunks_exact(3).map(|p| p[2]).fold(f32::MAX, f32::min);
    assert!(
        (f64::from(floor) - 0.201).abs() < 1.0e-5,
        "isolated one-sided post beside paired patch at {floor}, expected 1 mm pull-in to 0.201"
    );
}

/// #14571: a sub-millimetre finish (0.8 mm, z in [0.2, 0.2008]) places its
/// outer face inside `cap_band` (1 mm) of the floor plane z = 0.2, yet outside
/// `flush_band` (~61 µm). That separate outer plane must not veto the paired
/// three-body interface at z = 0.2.
#[test]
fn sub_mm_three_body_finish_outer_face_does_not_veto_floor_14571() {
    let mut host =
        GeometryRouter::make_box_mesh(Point3::new(0.0, 0.0, 0.0), Point3::new(4.0, 3.0, 0.2));
    host.merge(&GeometryRouter::make_box_mesh(
        Point3::new(0.0, 0.0, 0.2),
        Point3::new(1.5, 3.0, 0.2008),
    ));
    host.merge(&GeometryRouter::make_box_mesh(
        Point3::new(1.5, 0.0, 0.2),
        Point3::new(4.0, 3.0, 0.2008),
    ));
    let cutter =
        GeometryRouter::make_box_mesh(Point3::new(1.0, 1.0, 0.2), Point3::new(2.0, 2.0, 0.2008));
    let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, Vector3::z());
    let floor = out.positions.chunks_exact(3).map(|p| p[2]).fold(f32::MAX, f32::min);
    assert!(
        (f64::from(floor) - 0.2).abs() < 1.0e-6,
        "sub-mm finish floor at {floor}, expected full depth 0.2 (not 0.2 mm pull-in)"
    );
}
