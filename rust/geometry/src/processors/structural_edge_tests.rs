// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

fn vertex(mesh: &Mesh, index: u32) -> Vector3<f64> {
    let base = index as usize * 3;
    Vector3::new(
        mesh.positions[base] as f64,
        mesh.positions[base + 1] as f64,
        mesh.positions[base + 2] as f64,
    )
}

fn normal(mesh: &Mesh, index: u32) -> Vector3<f64> {
    let base = index as usize * 3;
    Vector3::new(
        mesh.normals[base] as f64,
        mesh.normals[base + 1] as f64,
        mesh.normals[base + 2] as f64,
    )
}

/// Asserts the tube is closed and that each triangle winds the way its
/// vertex normals face, and returns its enclosed volume (positive: outward).
fn closed_outward_volume(mesh: &Mesh) -> f64 {
    assert!(crate::mesh_check::directed_closed_exact(mesh), "tube must be closed");
    for triangle in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [triangle[0], triangle[1], triangle[2]];
        let face = (vertex(mesh, b) - vertex(mesh, a)).cross(&(vertex(mesh, c) - vertex(mesh, a)));
        for index in [a, b, c] {
            assert!(face.dot(&normal(mesh, index)) > 0.0, "triangle {triangle:?} winds against its normal");
        }
    }
    crate::mesh_check::signed_volume(mesh)
}

/// The distinct vertex normals, rounded.
fn side_normals(mesh: &Mesh) -> std::collections::BTreeSet<[i64; 3]> {
    (0..mesh.vertex_count() as u32)
        .map(|index| {
            let n = normal(mesh, index);
            [n.x, n.y, n.z].map(|c| (c * 1e4).round() as i64)
        })
        .collect()
}

fn rounded(v: [f64; 3]) -> [i64; 3] {
    v.map(|c| (c * 1e4).round() as i64)
}

const STRAIGHT: [Point3<f64>; 2] = [Point3::new(0.0, 0.0, 0.0), Point3::new(4.0, 0.0, 0.0)];

#[test]
fn straight_edge_is_a_closed_square_tube_of_the_half_width() {
    let mesh = tube_mesh(&STRAIGHT, None, 0.25);
    // Four sides of two point pairs, plus two caps.
    assert_eq!(mesh.vertex_count(), 4 * 2 * 2 + 2 * 4);
    assert_eq!(mesh.indices.len(), (4 * 2 + 2 * 2) * 3);
    let volume = closed_outward_volume(&mesh);
    assert!((volume - 4.0 * 0.5 * 0.5).abs() < 1e-6, "volume {volume}");
    for corner in mesh.positions.chunks_exact(3) {
        assert!((corner[1].abs() - 0.25).abs() < 1e-7 && (corner[2].abs() - 0.25).abs() < 1e-7);
    }
}

#[test]
fn default_frame_takes_global_z_or_global_x_for_a_vertical_edge() {
    let horizontal = side_normals(&tube_mesh(&STRAIGHT, None, 0.1));
    for n in [[0., 0., 1.], [0., 0., -1.], [0., 1., 0.], [0., -1., 0.]] {
        assert!(horizontal.contains(&rounded(n)), "missing side normal {n:?}");
    }
    let vertical = tube_mesh(&[Point3::new(0.0, 0.0, 0.0), Point3::new(0.0, 0.0, 3.0)], None, 0.1);
    closed_outward_volume(&vertical);
    // Local z = global X; y = z × x = X × Z = -Y.
    let normals = side_normals(&vertical);
    for n in [[1., 0., 0.], [-1., 0., 0.], [0., 1., 0.], [0., -1., 0.]] {
        assert!(normals.contains(&rounded(n)), "missing side normal {n:?}");
    }
}

#[test]
fn axis_turns_the_section_about_the_edge() {
    let axis = Vector3::new(0.0, 1.0, 1.0).normalize();
    let mesh = tube_mesh(&STRAIGHT, Some(axis), 0.1);
    closed_outward_volume(&mesh);
    // z = Axis, y = z × x = (0, 1, -1)/√2.
    let r = std::f64::consts::FRAC_1_SQRT_2;
    let normals = side_normals(&mesh);
    for n in [[0., r, r], [0., -r, -r], [0., r, -r], [0., -r, r]] {
        assert!(normals.contains(&rounded(n)), "missing side normal {n:?}");
    }
    // The +z side (side 0) faces the Axis.
    assert_eq!(rounded(normal(&mesh, 0).into()), rounded([0., r, r]));
}

#[test]
fn axis_not_orthogonal_to_the_edge_is_projected_and_a_parallel_one_falls_back() {
    // Tilted towards Y, so its projection (+Y) differs from the default +Z.
    let tilted = tube_mesh(&STRAIGHT, Some(Vector3::new(1.0, 1.0, 0.0).normalize()), 0.1);
    assert_eq!(rounded(normal(&tilted, 0).into()), rounded([0., 1., 0.]));
    let parallel = tube_mesh(&STRAIGHT, Some(Vector3::x()), 0.1);
    assert_eq!(rounded(normal(&parallel, 0).into()), rounded([0., 0., 1.]));
}

#[test]
fn obtuse_bend_parallel_transports_one_top_side() {
    let mesh = tube_mesh(
        &[Point3::new(0.0, 0.0, 0.0), Point3::new(1.0, 0.0, 0.0), Point3::new(0.0, 0.25, 0.0)],
        None,
        0.01,
    );
    closed_outward_volume(&mesh);
    // The 166° turn splits the tube in two; local z is carried across, so
    // every side faces +Z, -Z or lies in the plane: none tilts.
    for index in 0..mesh.vertex_count() as u32 {
        let z = normal(&mesh, index).z;
        assert!(z.abs() < 1e-6 || (z.abs() - 1.0).abs() < 1e-6, "side tilted at vertex {index}: {z}");
    }
    assert!((0..mesh.vertex_count() as u32).any(|index| normal(&mesh, index).z > 1.0 - 1e-6), "no top side");
}

#[test]
fn closed_path_has_no_caps_and_reuses_the_first_point_at_the_seam() {
    let mesh = tube_mesh(
        &[
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(1.0, 0.0, 0.0),
            Point3::new(1.0, 1.0, 0.0),
            Point3::new(0.0, 1.0, 0.0),
            Point3::new(0.0, 0.0, 0.0),
        ],
        None,
        0.1,
    );
    assert_eq!(mesh.vertex_count(), 4 * 4 * 2, "the closing point must share point 0");
    assert_eq!(mesh.indices.len(), 4 * 4 * 6);
    let volume = closed_outward_volume(&mesh);
    // A mitered square frame: outer 1.2² minus inner 0.8², 0.2 high.
    assert!((volume - (1.44 - 0.64) * 0.2).abs() < 1e-6, "volume {volume}");
}

#[test]
fn subnormal_span_keeps_one_frame_per_span_without_panicking() {
    let mesh = tube_mesh(&[Point3::new(0.0, 0.0, 0.0), Point3::new(1e-200, 0.0, 0.0)], None, 0.1);

    assert_eq!(mesh.vertex_count(), 4 * 2 * 2 + 2 * 4);
    assert!(mesh.positions.iter().all(|coordinate| coordinate.is_finite()));
    assert!(mesh.normals.iter().all(|coordinate| coordinate.is_finite()));
}

#[test]
fn closed_edge_curve_sense_survives_oriented_edge_resolution() {
    let source = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCVERTEXPOINT(#1);\
        #3=IFCCARTESIANPOINT((2.,0.,0.));#4=IFCCARTESIANPOINT((0.,1.,1.));\
        #5=IFCPOLYLINE((#1,#3,#4,#1));#6=IFCEDGECURVE(#2,#2,#5,.F.);\
        #7=IFCORIENTEDEDGE(*,*,#6,.F.);";
    let mut decoder = EntityDecoder::new(source);

    let direct = decoder.decode_by_id(6).unwrap();
    let direct_points = resolve_edge_points(
        &direct,
        &mut decoder,
        crate::TessellationQuality::Medium,
        0,
        &mut HashSet::new(),
    )
    .unwrap();
    assert_eq!(direct_points[1], Point3::new(0.0, 1.0, 1.0));

    let oriented = decoder.decode_by_id(7).unwrap();
    let oriented_points = resolve_edge_points(
        &oriented,
        &mut decoder,
        crate::TessellationQuality::Medium,
        0,
        &mut HashSet::new(),
    )
    .unwrap();
    assert_eq!(oriented_points[1], Point3::new(2.0, 0.0, 0.0));
}

#[test]
fn axis_crossing_keeps_the_square_continuous_along_a_polyline() {
    // #4206 tube joints, review of #12087.
    // Axis +X projects to (1,-1,0) on the first span and (1,1,0) on the
    // second, so the plain projection turns y from +Z to -Z: the tube would
    // twist half a turn and its outgoing sides would face both ways.
    let mesh = tube_mesh(
        &[Point3::new(0.0, 0.0, 0.0), Point3::new(1.0, 1.0, 0.0), Point3::new(2.0, 0.0, 0.0)],
        Some(Vector3::x()),
        0.1,
    );
    let volume = closed_outward_volume(&mesh);
    assert!(volume > 0.0, "volume {volume}");
    // The first span keeps the authored orientation: its +z side faces the
    // projected Axis, (1,-1,0)/√2.
    let r = std::f64::consts::FRAC_1_SQRT_2;
    assert_eq!(rounded(normal(&mesh, 0).into()), rounded([r, -r, 0.]));
}

#[test]
fn short_span_after_a_bend_does_not_reverse_its_inside_wall() {
    // #4206 tube joints, review of #12087.
    // A right-angle bend into a 0.025 leg, and a 150° turn into a 0.1 leg:
    // the miter at the bend reaches past the short leg's end, so mitered its
    // inside wall would run backwards against its normal.
    let (cos, sin) = (150f64.to_radians().cos(), 150f64.to_radians().sin());
    for end in [
        Point3::new(1.0, 0.025, 0.0),
        Point3::new(1.0 + 0.1 * cos, 0.1 * sin, 0.0),
        // A near-reversal (177°) with a long leg: the miter would fold.
        Point3::new(0.2, 0.05, 0.0),
    ] {
        let mesh = tube_mesh(&[Point3::new(0.0, 0.0, 0.0), Point3::new(1.0, 0.0, 0.0), end], None, 0.05);
        let volume = closed_outward_volume(&mesh);
        assert!(volume > 0.0, "volume {volume} ending at {end:?}");
    }
}

#[test]
fn closed_path_splits_only_at_the_joints_a_short_chamfer_cannot_serve() {
    // #4206 tube joints, review of #12087.
    // A 2 m square loop with one 0.028 m chamfer at a corner: the two joints
    // of the chamfer split (the loop is walked from the first one), the three
    // square corners stay mitered.
    let mesh = tube_mesh(
        &[
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(2.0, 0.0, 0.0),
            Point3::new(2.0, 2.0, 0.0),
            Point3::new(0.02, 2.0, 0.0),
            Point3::new(0.0, 1.98, 0.0),
            Point3::new(0.0, 0.0, 0.0),
        ],
        None,
        0.05,
    );
    assert!(closed_outward_volume(&mesh) > 0.0);
    // Two open pieces: the chamfer (2 points) and the rest (5 points, the
    // first again at the end), each with 8 vertices per point and 8 for caps.
    assert_eq!(mesh.vertex_count(), (2 * 8 + 8) + (5 * 8 + 8));
}

#[test]
fn bends_past_a_quarter_turn_and_reversals_stay_closed_and_outward() {
    // #4206 tube joints, review of #12087.
    let (c, s) = (100f64.to_radians().cos(), 100f64.to_radians().sin());
    let (c2, s2) = (135f64.to_radians().cos(), 135f64.to_radians().sin());
    let o = Point3::new(0.0, 0.0, 0.0);
    let cases: [(&[Point3<f64>], Option<Vector3<f64>>); 4] = [
        // Bends in a plane holding the default z: projection would flip y.
        (&[o, Point3::new(1.0, 0.0, 0.0), Point3::new(1.0 + c, 0.0, s)], None),
        (&[o, Point3::new(1.0, 0.0, 0.0), Point3::new(1.0 + c2, 0.0, s2)], None),
        // An exact reversal: no miter, so the tube splits.
        (&[o, Point3::new(2.0, 0.0, 0.0), Point3::new(1.0, 0.0, 0.0)], None),
        // A closed loop whose projected Axis crosses over.
        (&[o, Point3::new(1.0, 1.0, 0.0), Point3::new(2.0, 0.0, 0.0), o], Some(Vector3::x())),
    ];
    for (points, axis) in cases {
        let volume = closed_outward_volume(&tube_mesh(points, axis, 0.05));
        assert!(volume > 0.0, "volume {volume} for {points:?}");
    }
}

#[test]
fn random_polylines_mesh_closed_outward_tubes() {
    // #4206 tube joints, review of #12087.
    // A fixed-seed sweep of short polylines (spans 0.02 to 1.02, any turn,
    // with and without an Axis): every tube must be closed with each
    // triangle wound the way its normals face.
    let mut state = 0x9E37_79B9_7F4A_7C15u64;
    let mut next = move || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state >> 11) as f64 / (1u64 << 53) as f64
    };
    for trial in 0..3000 {
        let count = 3 + (next() * 3.0) as usize;
        let mut points = vec![Point3::new(0.0, 0.0, 0.0)];
        for _ in 1..count {
            let direction = Vector3::new(next() - 0.5, next() - 0.5, next() - 0.5);
            let Some(direction) = direction.try_normalize(1e-6) else { continue };
            let last = *points.last().unwrap();
            points.push(last + direction * (0.02 + next()));
        }
        let axis = (trial % 2 == 0).then(|| Vector3::new(next() - 0.5, next() - 0.5, next() - 0.5));
        let mesh = tube_mesh(&points, axis.and_then(|axis| axis.try_normalize(1e-6)), 0.05);
        let volume = std::panic::catch_unwind(|| closed_outward_volume(&mesh));
        assert!(matches!(volume, Ok(v) if v > 0.0), "trial {trial}: {points:?} axis {axis:?}");
    }
}

#[test]
fn near_reversal_on_long_spans_splits_instead_of_growing_a_spike() {
    // #4206 tube joints, review of #12087.
    // A 177° turn between 10 m spans: the miter would run about 38
    // half-widths past the joint (x near 11.9); split, nothing passes
    // x = 10 by more than the run-on and the section.
    let mesh = tube_mesh(
        &[Point3::new(0.0, 0.0, 0.0), Point3::new(10.0, 0.0, 0.0), Point3::new(0.0, 0.5, 0.0)],
        None,
        0.05,
    );
    assert!(closed_outward_volume(&mesh) > 0.0);
    let max_x = mesh.positions.chunks_exact(3).map(|p| p[0]).fold(f32::MIN, f32::max);
    assert!(max_x < 10.2, "spike to x = {max_x}");
}

#[test]
fn split_pieces_run_on_past_the_joint_and_cover_its_outer_corner() {
    // #4206 tube joints, review of #12087. The right-angle bend into a 0.025
    // leg splits; the incoming piece runs on to x = 1.05, reaching the outer
    // corner (1.05, -0.05) its square end at x = 1 would leave open.
    let mesh = tube_mesh(
        &[Point3::new(0.0, 0.0, 0.0), Point3::new(1.0, 0.0, 0.0), Point3::new(1.0, 0.025, 0.0)],
        None,
        0.05,
    );
    let reaches = |x: f32, y: f32| {
        mesh.positions.chunks_exact(3).any(|p| (p[0] - x).abs() < 1e-6 && (p[1] - y).abs() < 1e-6)
    };
    assert!(reaches(1.05, -0.05), "the outer corner of the turn is open");
}

#[test]
fn non_finite_direction_is_no_direction() {
    // #4206 review of #12087: an Axis whose ratios read NaN or infinite
    // falls back to the default frame instead of a NaN frame.
    for bad in [f64::NAN, f64::INFINITY] {
        assert!(stable_unit_direction(Vector3::new(bad, 0.0, 1.0)).is_none());
    }
    let mesh = tube_mesh(&STRAIGHT, stable_unit_direction(Vector3::new(f64::NAN, 0.0, 1.0)), 0.1);
    assert!(mesh.positions.iter().chain(&mesh.normals).all(|c| c.is_finite()));
}
