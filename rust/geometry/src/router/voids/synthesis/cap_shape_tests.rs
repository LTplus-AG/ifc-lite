// SPDX-License-Identifier: MPL-2.0
use super::{GeometryRouter, Mesh, Point3, Vector3};

fn through_box() -> (Mesh, Mesh) {
    let host = GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(4., 4., 1.));
    let cutter = GeometryRouter::make_box_mesh(Point3::new(1., 1., 0.), Point3::new(2., 2., 1.));
    (host, cutter)
}

fn oriented_box(
    center: [f64; 3],
    d: Vector3<f64>,
    u_range: [f64; 2],
    v_range: [f64; 2],
    d_range: [f64; 2],
) -> Mesh {
    let depth = d.normalize();
    let seed = if depth.z.abs() < 0.9 {
        Vector3::z()
    } else {
        Vector3::y()
    };
    let cross_a = seed.cross(&depth).normalize();
    let cross_b = depth.cross(&cross_a).normalize();
    let origin = Vector3::new(center[0], center[1], center[2]);
    let mut mesh = GeometryRouter::make_box_mesh(
        Point3::new(u_range[0], v_range[0], d_range[0]),
        Point3::new(u_range[1], v_range[1], d_range[1]),
    );
    for p in mesh.positions.chunks_exact_mut(3) {
        let w = origin
            + cross_a * f64::from(p[0])
            + cross_b * f64::from(p[1])
            + depth * f64::from(p[2]);
        p[0] = w.x as f32;
        p[1] = w.y as f32;
        p[2] = w.z as f32;
    }
    for n in mesh.normals.chunks_exact_mut(3) {
        let w = cross_a * f64::from(n[0]) + cross_b * f64::from(n[1]) + depth * f64::from(n[2]);
        n[0] = w.x as f32;
        n[1] = w.y as f32;
        n[2] = w.z as f32;
    }
    mesh
}

fn depth_range(mesh: &Mesh, d: Vector3<f64>) -> (f64, f64) {
    let unit = d.normalize();
    mesh.positions
        .chunks_exact(3)
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), p| {
            let s = Vector3::new(f64::from(p[0]), f64::from(p[1]), f64::from(p[2])).dot(&unit);
            (lo.min(s), hi.max(s))
        })
}

#[test]
fn an_interior_ring_vetoes_only_its_own_end_15465() {
    let (host, mut cutter) = through_box();
    // A second solid lies entirely within the bottom quarter of the depth.
    // Its facets would translate intact, but the solid would leave the host.
    cutter.merge(&GeometryRouter::make_box_mesh(
        Point3::new(2.5, 1., 0.1),
        Point3::new(3., 2., 0.2),
    ));
    for d in [Vector3::z(), -Vector3::z()] {
        let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, d);
        let (lo, hi) = out.bounds();
        assert_eq!(lo.z, 0.);
        assert!(hi.z > 1.1, "safe end lost its clearance");
        for p in out.positions.chunks_exact(3).filter(|p| p[0] > 2.) {
            assert!(p[2] == 0.1 || p[2] == 0.2);
        }
    }
}

#[test]
fn nearly_axial_sides_still_get_clearance_15465() {
    let (host, cutter) = through_box();
    for (degrees, clear) in [(0.3_f32, true), (0.4, false)] {
        let mut tilted = cutter.clone();
        for p in tilted.positions.chunks_exact_mut(3) {
            p[0] += degrees.to_radians().tan() * p[2];
        }
        let out = GeometryRouter::extend_opening_mesh_through_host(&tilted, &host, Vector3::z());
        if clear {
            let (lo, hi) = out.bounds();
            assert!(lo.z < -0.1 && hi.z > 1.1);
        } else {
            assert_eq!(out.positions, tilted.positions, "the sides would pivot");
        }
    }
}

#[test]
fn oblique_far_from_origin_flat_caps_still_get_clearance_15465() {
    // At (3000, -3000, 0) along d = (1, 1, 0)/sqrt(2), projected depth cancels
    // near 0 while f32 cap-plane rounding spreads by ~173 um. The 8-corner
    // flush band (~1.2 mm) accommodates that spread so both flat caps clear.
    let d = Vector3::new(1., 1., 0.).normalize();
    let host = oriented_box([3000., -3000., 0.], d, [-2., 2.], [-1., 2.], [-0.5, 0.5]);
    let cutter = oriented_box([3000., -3000., 0.], d, [-0.3, 0.7], [0., 1.], [-0.5, 0.5]);
    let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, d);
    let (lo, hi) = depth_range(&out, d);
    assert!(
        lo < -0.6 && hi > 0.6,
        "flat oblique caps lost clearance near (3000, -3000): ({lo}, {hi})"
    );
}

#[test]
fn oblique_far_from_origin_inner_rim_still_vetoes_15465() {
    // At (2000, 2000, 0) along d = (1, 1, 0)/sqrt(2), projected depth (~2829 m)
    // overstates the coordinate magnitude (2000 m). An inner rim inset by
    // 8/8192 m (~977 um) sits past the 8-corner flush band (~801 um) yet inside
    // a depth-only band (~1.13 mm) and must veto both ends.
    let d = Vector3::new(1., 1., 0.).normalize();
    let host = oriented_box([2000., 2000., 0.], d, [-1., 2.], [-1., 2.], [0., 1.]);
    let mut cutter = oriented_box([2000., 2000., 0.], d, [0., 1.], [0., 1.], [0., 1.]);
    let inset = 8. / 8192.;
    cutter.merge(&oriented_box(
        [2000., 2000., 0.],
        d,
        [0.25, 0.75],
        [0.25, 0.75],
        [inset, 1. - inset],
    ));
    let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, d);
    assert_eq!(
        out.positions, cutter.positions,
        "inner rim past 8-corner flush band must veto both ends"
    );
}

#[test]
fn glued_straight_side_ring_keeps_clearance_at_both_ends_15465() {
    // Two cap-to-cap extrusions (0.06 m + 0.24 m): `remove_internal_membrane`
    // drops the interior caps at z = 0.06 while keeping the mid-cutter ring of
    // straight-side vertices inside the 25% band (0.075 m).
    let host = GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(4., 4., 0.3));
    let mut cutter =
        GeometryRouter::make_box_mesh(Point3::new(1., 1., 0.), Point3::new(2., 2., 0.06));
    cutter.merge(&GeometryRouter::make_box_mesh(
        Point3::new(1., 1., 0.06),
        Point3::new(2., 2., 0.3),
    ));
    for d in [Vector3::z(), -Vector3::z()] {
        let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, d);
        assert_eq!(out.triangle_count(), 20, "internal membrane must be removed");
        let (lo, hi) = out.bounds();
        assert!(
            lo.z < -0.05 && hi.z > 0.35,
            "glued straight-side ring lost clearance: ({}, {})",
            lo.z,
            hi.z
        );
    }
}

#[test]
fn tilted_cap_within_detect_cone_is_conservatively_preserved_15465() {
    // Within `detect`'s ~10 deg cap-parallel cone (5 deg here): a flat cutter
    // cap meeting a tilted host surface keeps clearance, while a cutter whose
    // own top cap tilts past `flush` is left unextended at that end.
    let slope = 5.0_f64.to_radians().tan();
    let tilt_top = |mesh: &mut Mesh| {
        for p in mesh.positions.chunks_exact_mut(3) {
            if p[2] > 0.5 {
                p[2] = (f64::from(p[2]) - slope * f64::from(p[1])) as f32;
            }
        }
    };
    let mut host = GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(4., 4., 1.));
    tilt_top(&mut host);

    let flat = GeometryRouter::make_box_mesh(Point3::new(1., 0., 0.), Point3::new(2., 1., 1.));
    let out_flat = GeometryRouter::extend_opening_mesh_through_host(&flat, &host, Vector3::z());
    let (lo, hi) = out_flat.bounds();
    assert!(
        lo.z < -0.1 && hi.z > 1.1,
        "flat cap against 5 deg host lost clearance: ({}, {})",
        lo.z,
        hi.z
    );

    let mut tilted_cap = flat.clone();
    tilt_top(&mut tilted_cap);
    let out_tilted =
        GeometryRouter::extend_opening_mesh_through_host(&tilted_cap, &host, Vector3::z());
    let (lo, hi) = out_tilted.bounds();
    assert!(lo.z < -0.1, "flat bottom end lost clearance: {}", lo.z);
    assert_eq!(hi.z, 1.0, "tilted top cap must stay unextended: {}", hi.z);
    for (a, b) in out_tilted
        .positions
        .chunks_exact(3)
        .zip(tilted_cap.positions.chunks_exact(3))
    {
        if b[2] > 0.5 {
            assert_eq!(a, b, "tilted top cap vertex moved");
        }
    }
}

fn qr_box(q_range: [f64; 2], r_range: [f64; 2], z_range: [f64; 2]) -> Mesh {
    // Exact linear map (q, r, z) -> ((q - r) / 2, (q + r) / 2, z), det = +1/2.
    let mut mesh = GeometryRouter::make_box_mesh(
        Point3::new(q_range[0], r_range[0], z_range[0]),
        Point3::new(q_range[1], r_range[1], z_range[1]),
    );
    let q_axis = Vector3::new(1., 1., 0.).normalize();
    let r_axis = Vector3::new(-1., 1., 0.).normalize();
    for p in mesh.positions.chunks_exact_mut(3) {
        let (q, r) = (f64::from(p[0]), f64::from(p[1]));
        p[0] = ((q - r) * 0.5) as f32;
        p[1] = ((q + r) * 0.5) as f32;
    }
    for n in mesh.normals.chunks_exact_mut(3) {
        let w = q_axis * f64::from(n[0]) + r_axis * f64::from(n[1]) + Vector3::z() * f64::from(n[2]);
        n[0] = w.x as f32;
        n[1] = w.y as f32;
        n[2] = w.z as f32;
    }
    mesh
}

#[test]
fn axis_normalization_boundary_keeps_blind_solid_fixed_15465() {
    // With dir = (1, 1, 0), `dir / dir.norm()` and `OpeningFrame::from_depth`'s
    // second normalization differ by 1 ULP. At the exact 25% ring boundary
    // (q = 1 on a q = [0, 4] span), the guard and the vertex-move loop must use
    // the exact same axis so the separate blind solid stays untouched while the
    // opposite end clears.
    let dir = Vector3::new(1., 1., 0.);
    let host = qr_box([0., 4.], [-6., 6.], [-1., 2.]);
    let mut cutter = qr_box([0., 4.], [-4., 0.], [0., 1.]);
    cutter.merge(&qr_box([1., 2.], [4.5, 5.], [0., 1.]));

    let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, dir);
    let (_, hi) = depth_range(&out, dir);
    assert!(hi > 3.3, "opposite end lost clearance: {hi}");

    let mut blind_verts = 0usize;
    for (moved, orig) in out
        .positions
        .chunks_exact(3)
        .zip(cutter.positions.chunks_exact(3))
    {
        if orig[1] - orig[0] > 4.0 {
            blind_verts += 1;
            assert_eq!(moved, orig, "blind solid vertex moved across 25% boundary");
        }
    }
    assert_eq!(blind_verts, 24, "expected all 24 blind-solid vertices");
}

#[test]
fn near_axis_box_caps_within_tilt_limit_keep_clearance_15465() {
    // `flat_contact::with_bounds` pairs an axis-aligned box with an authored
    // depth tilted by 0.01..0.3 deg. Its outer caps span >61 um along `d` yet
    // stay unsplit inside the 25% ring and within 0.35 deg of perpendicular, so
    // they translate rigidly and keep clearance; a 0.4 deg tilt stays vetoed.
    let host = GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(1., 2., 8.));
    let cutter = GeometryRouter::make_box_mesh(Point3::new(0., 0.5, 0.), Point3::new(1., 1.5, 8.));
    for (degrees, clear) in [(0.01_f64, true), (0.2, true), (-0.2, true), (0.4, false)] {
        let (sin, cos) = degrees.to_radians().sin_cos();
        let d = Vector3::new(sin, 0., cos);
        let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, d);
        if clear {
            let (lo, hi) = depth_range(&out, d);
            assert!(
                lo < -1.0 && hi > 9.0,
                "near-axis box at {degrees} deg lost clearance: ({lo}, {hi})"
            );
        } else {
            assert_eq!(
                out.positions, cutter.positions,
                "box tilted {degrees} deg past 0.35 deg must stay unextended"
            );
        }
    }
}

#[test]
fn two_axis_near_axis_box_caps_keep_clearance_15465() {
    // Tilting along two cross axes (0.081 deg) leaves one triangle of each
    // planar box cap ~1 mm from the depth extremum (> 61 um flush). Whole-cap
    // plane membership must still grant clearance at both ends.
    let host = GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(1., 2., 8.));
    let cutter = GeometryRouter::make_box_mesh(Point3::new(0., 0.5, 0.), Point3::new(1., 1.5, 8.));
    let d = Vector3::new(0.001, -0.001, 1.0).normalize();
    for axis in [d, -d] {
        let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, axis);
        let (lo, hi) = depth_range(&out, d);
        assert!(
            lo < -1.0 && hi > 9.0,
            "two-axis near-axis box lost clearance: ({lo}, {hi})"
        );
    }
}

#[test]
fn shallow_wedge_roof_vetoes_only_its_own_end_15465() {
    // A closed triangular prism with XZ (2.5, 0), (3.5, 0), (3.5, 0.005)
    // extruded y = 1..2 has a 0.286 deg sloping roof touching z = 0 whose
    // outward normal opposes the bottom cap. It must veto its end (both +Z and
    // symmetric -Z) while the safe opposite end clears.
    let (host, mut cutter) = through_box();
    let p = [
        Point3::new(2.5, 1., 0.),
        Point3::new(3.5, 1., 0.),
        Point3::new(3.5, 1., 0.005),
        Point3::new(2.5, 2., 0.),
        Point3::new(3.5, 2., 0.),
        Point3::new(3.5, 2., 0.005),
    ];
    let tris: [[usize; 3]; 8] = [
        [0, 1, 2],
        [3, 5, 4],
        [0, 3, 4],
        [0, 4, 1],
        [1, 4, 5],
        [1, 5, 2],
        [0, 2, 5],
        [0, 5, 3],
    ];
    let mut wedge = Mesh::with_capacity(24, 24);
    for [i, j, k] in tris {
        let n = (p[j] - p[i]).cross(&(p[k] - p[i])).normalize();
        let b = wedge.vertex_count() as u32;
        wedge.add_vertex(p[i], n);
        wedge.add_vertex(p[j], n);
        wedge.add_vertex(p[k], n);
        wedge.add_triangle(b, b + 1, b + 2);
    }
    cutter.merge(&wedge);

    for d in [Vector3::z(), -Vector3::z()] {
        let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, d);
        let (_, hi) = out.bounds();
        assert!(hi.z > 1.1, "safe opposite end lost clearance: {}", hi.z);
        let mut wedge_verts = 0usize;
        for (moved, orig) in out
            .positions
            .chunks_exact(3)
            .zip(cutter.positions.chunks_exact(3))
        {
            if orig[0] > 2.0 {
                wedge_verts += 1;
                assert_eq!(moved, orig, "shallow wedge vertex moved");
            }
        }
        assert_eq!(wedge_verts, 24, "expected all 24 wedge vertices");
    }
}

#[test]
fn unused_vertex_cannot_push_blind_floor_15465() {
    // An unused vertex at z = 0 lowers `frame.caps()` to lo = 0 (qualifying
    // host exit) while the real cutter floor sits blind at z = 0.125 inside the
    // 25% ring. The blind floor must stay fixed while the safe top clears.
    let (host, _) = through_box();
    let mut cutter =
        GeometryRouter::make_box_mesh(Point3::new(1., 1., 0.125), Point3::new(2., 2., 1.));
    cutter.add_vertex(Point3::new(1.5, 1.5, 0.), -Vector3::z());

    for d in [Vector3::z(), -Vector3::z()] {
        let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, d);
        let (_, hi) = out.bounds();
        assert!(hi.z > 1.1, "safe top end lost clearance: {}", hi.z);
        let mut floor_refs = 0usize;
        for &i in &out.indices {
            let orig_z = cutter.positions[3 * i as usize + 2];
            let moved_z = out.positions[3 * i as usize + 2];
            if orig_z < 0.5 {
                floor_refs += 1;
                assert_eq!(moved_z, 0.125, "blind floor moved by unused vertex");
            }
        }
        assert!(floor_refs > 0, "expected referenced blind-floor vertices");
    }
}

#[test]
fn coplanar_inclined_detached_box_vetoes_its_end_15465() {
    // Two separate boxes whose lower caps share one 0.224 deg inclined plane
    // z = (x - 1) / 256: only the first touches z = 0 while the second sits
    // 5.86..9.77 mm inside the host with zero contact. Both +Z and -Z must keep
    // all lower-cap vertices fixed while the safe opposite end clears.
    let (host, mut cutter) = through_box();
    cutter.merge(&GeometryRouter::make_box_mesh(
        Point3::new(2.5, 1., 0.),
        Point3::new(3.5, 2., 1.),
    ));
    for p in cutter.positions.chunks_exact_mut(3) {
        if p[2] == 0.0 {
            p[2] = ((f64::from(p[0]) - 1.0) / 256.0) as f32;
        }
    }

    for d in [Vector3::z(), -Vector3::z()] {
        let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, d);
        let (_, hi) = out.bounds();
        assert!(hi.z > 1.1, "safe opposite end lost clearance: {}", hi.z);
        let mut lower_verts = 0usize;
        for (moved, orig) in out
            .positions
            .chunks_exact(3)
            .zip(cutter.positions.chunks_exact(3))
        {
            if orig[2] < 0.5 {
                lower_verts += 1;
                assert_eq!(moved, orig, "inclined detached lower-cap vertex moved");
            }
        }
        assert_eq!(lower_verts, 24, "expected all 24 lower-cap vertices");
    }
}

#[test]
fn incomplete_or_malformed_aabb_box_vetoes_near_axis_extension_15465() {
    // Near-axis AABB fast path requires a complete 6-face closed box (12
    // non-degenerate triangles, 2 per face sharing a diagonal, consistent
    // winding across all 6 faces). Dropping a side, replacing a side with a
    // duplicate face, duplicating one triangle on a face, or reversing a face
    // must all fall off the fast path and veto the 0.2 deg tilted box.
    let host = GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(1., 2., 8.));
    let base = GeometryRouter::make_box_mesh(Point3::new(0., 0.5, 0.), Point3::new(1., 1.5, 8.));
    let (sin, cos) = 0.2_f64.to_radians().sin_cos();
    let d = Vector3::new(sin, 0., cos);

    let mut missing_side = base.clone();
    missing_side.indices.truncate(30);

    let mut duplicate_face = base.clone();
    duplicate_face.indices.copy_within(24..30, 30);

    let mut duplicate_tri = base.clone();
    duplicate_tri.indices.copy_within(30..33, 33);

    let mut reversed_face = base.clone();
    reversed_face.indices.swap(31, 32);
    reversed_face.indices.swap(34, 35);

    for (label, cutter) in [
        ("missing +X side", missing_side),
        ("duplicate -X replacing +X", duplicate_face),
        ("duplicate half on +X", duplicate_tri),
        ("reversed +X face", reversed_face),
    ] {
        for axis in [d, -d] {
            let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, axis);
            assert_eq!(
                out.positions, cutter.positions,
                "{label} must veto near-axis extension"
            );
        }
    }
}

#[test]
fn non_finite_or_partial_triplets_fail_closed_15465() {
    // A NaN on a referenced vertex must not poison the cross-product guard into
    // shifting a finite blind floor; partial position/index triplets must also
    // fail closed and leave the mesh untouched.
    let (host, base) = through_box();

    let mut nan_cutter =
        GeometryRouter::make_box_mesh(Point3::new(1., 1., 0.125), Point3::new(2., 2., 1.));
    nan_cutter.add_vertex(Point3::new(1.5, 1.5, 0.), -Vector3::z());
    nan_cutter.positions[0] = f32::NAN;
    for d in [Vector3::z(), -Vector3::z()] {
        let out = GeometryRouter::extend_opening_mesh_through_host(&nan_cutter, &host, d);
        assert_eq!(out.positions.len(), nan_cutter.positions.len());
        assert!(
            out.positions
                .iter()
                .zip(&nan_cutter.positions)
                .all(|(a, b)| a.to_bits() == b.to_bits()),
            "NaN vertex must fail closed without shifting blind floor"
        );
    }

    let mut partial_pos = base.clone();
    partial_pos.positions.push(0.0);
    let out_pos = GeometryRouter::extend_opening_mesh_through_host(&partial_pos, &host, Vector3::z());
    assert_eq!(
        out_pos.positions, partial_pos.positions,
        "partial position triplet must fail closed"
    );

    let mut partial_idx = base;
    partial_idx.indices.push(0);
    let out_idx = GeometryRouter::extend_opening_mesh_through_host(&partial_idx, &host, Vector3::z());
    assert_eq!(
        out_idx.positions, partial_idx.positions,
        "partial index triplet must fail closed"
    );
    assert_eq!(
        out_idx.indices, partial_idx.indices,
        "partial index tail must remain untouched"
    );
}

#[test]
fn out_of_bounds_index_fails_closed_before_deseam_15465() {
    // An out-of-bounds vertex index must be rejected before
    // `remove_internal_membrane` indexes `positions`, returning the original
    // mesh unchanged without panicking.
    let (host, mut cutter) = through_box();
    cutter.indices[0] = cutter.vertex_count() as u32;
    for d in [Vector3::z(), -Vector3::z()] {
        let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, d);
        assert_eq!(out.positions, cutter.positions);
        assert_eq!(out.indices, cutter.indices);
    }
}

#[test]
fn glued_cutter_with_trailing_partial_index_fails_closed_15465() {
    // A trailing partial index on a glued cutter must fail closed before
    // `remove_internal_membrane` rebuilds complete triangles and drops the
    // malformed tail.
    let host = GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(4., 4., 0.3));
    let mut cutter =
        GeometryRouter::make_box_mesh(Point3::new(1., 1., 0.), Point3::new(2., 2., 0.06));
    cutter.merge(&GeometryRouter::make_box_mesh(
        Point3::new(1., 1., 0.06),
        Point3::new(2., 2., 0.3),
    ));
    cutter.indices.push(0);
    for d in [Vector3::z(), -Vector3::z()] {
        let out = GeometryRouter::extend_opening_mesh_through_host(&cutter, &host, d);
        assert_eq!(out.positions, cutter.positions);
        assert_eq!(out.indices, cutter.indices);
    }
}
