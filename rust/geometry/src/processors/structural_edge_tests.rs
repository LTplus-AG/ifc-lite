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
    // Side 0 (local +z) of all three points: the first 6 vertices.
    for index in 0..6 {
        assert!(normal(&mesh, index).z > 1.0 - 1e-6, "top side twisted at vertex {index}");
    }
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
