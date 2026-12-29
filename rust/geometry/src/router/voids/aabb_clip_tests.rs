// SPDX-License-Identifier: MPL-2.0

//! Behavioral witnesses for the rectangular opening fallback (#13373).

use super::*;
use crate::mesh_check::surface_area;
use crate::TessellationQuality;

fn triangle(points: [Point3<f64>; 3]) -> Mesh {
    let mut mesh = Mesh::new();
    for point in points {
        mesh.positions
            .extend(point.coords.iter().map(|&v| v as f32));
    }
    // No vertex normals. The cut must carry the geometric normal to each fragment.
    mesh.add_triangle(0, 1, 2);
    mesh
}

fn cut(mesh: &Mesh, min: Point3<f64>, max: Point3<f64>) -> Mesh {
    Execution::new(TessellationQuality::Medium).cut_rectangular_opening(mesh, min, max)
}

#[test]
fn one_and_two_inside_vertices_preserve_area_and_winding_13373() {
    // Both triangles have area 8. The plane x = 0 leaves either a trapezoid
    // or a triangle on its negative side. Rotate through all corner orderings.
    for (top, area, count) in [(-2., 6., 2), (2., 2., 1)] {
        let mut corners = [
            Point3::new(-2., 0., 0.),
            Point3::new(2., 0., 0.),
            Point3::new(top, 4., 0.),
        ];
        for _ in 0..3 {
            let result = cut(
                &triangle(corners),
                Point3::new(0., -5., -1.),
                Point3::new(5., 5., 1.),
            );
            assert_eq!(result.indices.len(), count * 3);
            assert_eq!(surface_area(&result), Some(area));
            assert!(result.positions.chunks_exact(3).all(|p| p[0] <= 0.));
            assert_eq!(result.normals.len(), result.positions.len());
            assert!(result.normals.chunks_exact(3).all(|n| n == [0., 0., 1.]));
            let point = |i: u32| {
                let k = i as usize * 3;
                Point3::from_slice(&result.positions[k..k + 3])
            };
            for tri in result.indices.chunks_exact(3) {
                let (a, b, c) = (point(tri[0]), point(tri[1]), point(tri[2]));
                assert!((b - a).cross(&(c - a)).z > 0.);
            }
            corners.rotate_left(1);
        }
    }
}

#[test]
fn flush_wall_roundoff_scales_with_position_and_triangle_area_13373() {
    // f32 stores the upper plane at 33.0, outside the f64 opening by more
    // than a fixed 1e-6. Only a real gap should leave the wall in place.
    let wall = triangle([
        Point3::new(33., -4., -4.),
        Point3::new(33., 4., -4.),
        Point3::new(33., -4., 4.),
    ]);
    let opening = |gap| {
        cut(
            &wall,
            Point3::new(32., -5., -5.),
            Point3::new(33. - gap, 5., 5.),
        )
    };
    assert!(opening(1.5e-6).indices.is_empty());
    assert_eq!(opening(1e-3).positions, wall.positions);
}

#[test]
fn oblique_separation_keeps_the_original_triangle_intact_13373() {
    // Both bounding boxes overlap [-1, 1]³. The first triangle is
    // separated only by its plane x+y+z=4. The second needs an edge cross
    // axis (x+y >= 2.5). Passing either to the clipper would subdivide it.
    for corners in [
        [
            Point3::new(4., 0., 0.),
            Point3::new(0., 4., 0.),
            Point3::new(0., 0., 4.),
        ],
        [
            Point3::new(2.5, 0., 0.),
            Point3::new(2.5, 2.5, 0.),
            Point3::new(0., 2.5, 0.),
        ],
    ] {
        let face = triangle(corners);
        let result = cut(&face, Point3::new(-1., -1., -1.), Point3::new(1., 1., 1.));
        assert_eq!(result.positions, face.positions);
        assert_eq!(result.indices, face.indices);
    }
}

#[test]
fn fragments_crossing_multiple_planes_are_emitted_only_once_13373() {
    // A 4x4 square split on its diagonal, cut by the central 2x2 square.
    // Each half of the opening crosses the diagonal at both corners.
    let mut mesh = Mesh::new();
    mesh.positions = vec![-2., -2., 0., 2., -2., 0., 2., 2., 0., -2., 2., 0.];
    mesh.indices = vec![0, 1, 2, 0, 2, 3];
    let result = cut(&mesh, Point3::new(-1., -1., -1.), Point3::new(1., 1., 1.));
    assert!((surface_area(&result).unwrap() - 12.).abs() < 1e-6);
    // Each outside piece must be entirely beyond at least one opening plane.
    for tri in result.indices.chunks_exact(3) {
        assert!([0, 1].into_iter().any(|axis| {
            [-1., 1.].into_iter().any(|sign| {
                tri.iter()
                    .all(|&i| sign * result.positions[i as usize * 3 + axis] >= 1.)
            })
        }));
    }
}

#[test]
fn an_outside_corner_in_the_epsilon_band_stays_on_its_edge_13373() {
    // The top corner is classified inside despite sitting just outside.
    // Interpolation must stop at the corner instead of extending the edge.
    let face = triangle([
        Point3::new(-2., 0., 0.),
        Point3::new(2., 0., 0.),
        Point3::new(-5e-7, 4., 0.),
    ]);
    let result = cut(&face, Point3::new(0., -5., -1.), Point3::new(5., 5., 1.));
    assert!((surface_area(&result).unwrap() - 4.).abs() < 1e-6);
    assert!(result.positions.chunks_exact(3).all(|p| p[0] <= 0.));
    assert!(result.positions.chunks_exact(3).any(|p| p == [-5e-7, 4., 0.]));
}

#[test]
fn a_corner_in_the_epsilon_band_does_not_duplicate_the_face_13373() {
    use crate::csg::ClipResult;

    // Only the tip enters the opening. A second clip with the plane
    // reversed would return the entire face, including that tip.
    let a = Point3::new(-2., 0., 0.);
    let tip = Point3::new(f64::from(5e-7_f32), 0., 0.);
    let b = Point3::new(-2., 4., 0.);
    let tri = Triangle::new(a, tip, b);
    let clipper = ClippingProcessor::new();
    let classify = |normal| clipper.clip_triangle(&tri, &Plane::new(Point3::origin(), normal));
    assert!(matches!(classify(Vector3::x()), ClipResult::Split(_)));
    assert!(matches!(classify(-Vector3::x()), ClipResult::AllFront(_)));

    let result = cut(
        &triangle([a, tip, b]),
        Point3::new(0., -5., -1.),
        Point3::new(5., 5., 1.),
    );
    assert!(result.positions.chunks_exact(3).all(|p| p[0] <= 0.));
    assert!((surface_area(&result).unwrap() - 4.).abs() < 1e-6);
}

#[test]
fn indeterminate_one_inside_split_keeps_the_exterior_triangle_14048() {
    // Only v0 is in the y = 0 plane's epsilon band; v1 sits one f32 ulp past
    // it, so the front-to-back denominator is ~1e-13 and the split is
    // indeterminate. The triangle reaches 10 m outside the opening, so it is
    // outside: carrying it inside deleted it and returned an empty mesh.
    let v1_y = f32::from_bits((-1e-6_f32).to_bits() + 1);
    let mut face = Mesh::new();
    face.positions = vec![0.1, -1e-6, 0.1, 0.4, v1_y, 0.1, 0.25, -10., 0.4];
    face.add_triangle(0, 1, 2);
    let result = cut(&face, Point3::new(0., 0., 0.), Point3::new(0.5, 0.5, 0.5));
    assert_eq!(result.positions, face.positions);
    assert_eq!(result.indices, face.indices);
}

#[test]
fn a_non_finite_triangle_is_kept_whatever_its_other_corners_14048() {
    // `f64::min`/`max` skipped the NaN corner, so the remaining two corners
    // decided: here both lie inside the opening and the face was deleted,
    // while the same face reaching the clipper is kept unchanged.
    let mut face = Mesh::new();
    face.positions = vec![f32::NAN, 0.5, 0.5, 0.5, 0.5, 0.5, 0.6, 0.6, 0.5];
    face.add_triangle(0, 1, 2);
    let result = cut(&face, Point3::new(0., 0., 0.), Point3::new(1., 1., 1.));
    assert_eq!(result.indices.len(), 3);
    assert!(result.positions[0].is_nan());
    assert_eq!(result.positions[3..], face.positions[3..]);
}

#[test]
fn flush_wall_on_an_origin_centred_opening_is_cut_14048() {
    // The same flush wall as the 13373 witness, but the opening is centred
    // on the origin: |center| ~ 1e-6 while the planes sit at +-33. A plane
    // slack scaled by |center| alone separated the wall and sealed the hole.
    let wall = triangle([
        Point3::new(33., -4., -4.),
        Point3::new(33., 4., -4.),
        Point3::new(33., -4., 4.),
    ]);
    let result = cut(&wall, Point3::new(-33., -5., -5.), Point3::new(33. - 1.5e-6, 5., 5.));
    assert!(result.indices.is_empty(), "flush wall survived: {:?}", result.positions);
}
