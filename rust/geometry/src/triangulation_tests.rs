// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for [`super`] (polygon triangulation). Split into a `*_tests.rs`
//! file (module-size-ratchet exempt) and attached via `#[path]`.

use super::*;

#[test]
fn test_triangulate_square() {
    let points = vec![
        Point2::new(0.0, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(1.0, 1.0),
        Point2::new(0.0, 1.0),
    ];

    let indices = triangulate_polygon(&points).unwrap();

    // Square should be split into 2 triangles = 6 indices
    assert_eq!(indices.len(), 6);
}

/// Twice the signed area of a triangle, as `quad_indices` computes it.
fn tri_area2(p: &[Point2<f64>], i: &[usize]) -> f64 {
    let (a, b, c) = (p[i[0]], p[i[1]], p[i[2]]);
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/// Twice the signed area of a closed ring (shoelace).
fn ring_area2(p: &[Point2<f64>]) -> f64 {
    (0..p.len())
        .map(|i| {
            let (a, b) = (p[i], p[(i + 1) % p.len()]);
            a.x * b.y - b.x * a.y
        })
        .sum()
}

/// Regression: the `n == 4` fast path hard-coded the 0-2 diagonal with no
/// convexity test, so a CONCAVE quad was split across a diagonal lying
/// OUTSIDE the polygon. Concrete numbers for this dart (reflex at vertex 1):
/// ring `2*area` is +32.0, `tri(0,1,2)` is -8.0 (wound BACKWARDS, entirely
/// outside the ring) and `tri(0,2,3)` is +40.0, double-covering that outside
/// region. The valid split is the 1-3 diagonal: +24.0 and +8.0, summing to
/// the ring's own +32.0.
/// Regression for #4579.
#[test]
fn concave_quad_is_split_across_an_interior_diagonal() {
    let dart = vec![
        Point2::new(0.0, 0.0),
        Point2::new(2.0, 2.0),
        Point2::new(4.0, 0.0),
        Point2::new(2.0, 10.0),
    ];
    let ring = ring_area2(&dart);
    assert_eq!(ring, 32.0, "fixture precondition: the ring is CCW, 2*A = 32");
    // Fixture precondition: the OLD hard-coded 0-2 split really is outside.
    assert_eq!(tri_area2(&dart, &[0, 1, 2]), -8.0);
    assert_eq!(tri_area2(&dart, &[0, 2, 3]), 40.0);

    let idx = triangulate_polygon(&dart).unwrap();
    assert_eq!(idx.len(), 6, "a quad yields exactly two triangles");
    let areas: Vec<f64> = idx.chunks_exact(3).map(|t| tri_area2(&dart, t)).collect();
    for a in &areas {
        assert!(
            a.signum() == ring.signum() && *a != 0.0,
            "triangle 2*area {a} must carry the ring's winding {ring}, got {areas:?}"
        );
    }
    let total: f64 = areas.iter().sum();
    assert_eq!(
        total, ring,
        "the two triangles must tile the ring exactly, no double cover"
    );
}

/// The mirrored (CW) dart, ROTATED so the reflex vertex lands on index 1
/// again. Rotation matters: reversing the CCW dart alone puts the reflex
/// vertex on index 2, where the hard-coded 0-2 diagonal happens to be the
/// correct one, so that ring passes with the defect present and proves
/// nothing. Here `tri(0,1,2)` is +8.0 against a ring of -32.0 (backwards,
/// outside) and `tri(0,2,3)` is -40.0; the 1-3 split is -16.0 and -16.0.
/// Regression for #4579.
#[test]
fn concave_quad_split_is_correct_for_a_clockwise_ring() {
    let dart = vec![
        Point2::new(4.0, 0.0),
        Point2::new(2.0, 2.0),
        Point2::new(0.0, 0.0),
        Point2::new(2.0, 10.0),
    ];
    let ring = ring_area2(&dart);
    assert_eq!(ring, -32.0, "fixture precondition: this ring is CW");
    assert_eq!(tri_area2(&dart, &[0, 1, 2]), 8.0, "the old 0-2 split is backwards here");

    let idx = triangulate_polygon(&dart).unwrap();
    let areas: Vec<f64> = idx.chunks_exact(3).map(|t| tri_area2(&dart, t)).collect();
    for a in &areas {
        assert!(
            *a < 0.0,
            "triangle 2*area {a} must stay clockwise like the ring, got {areas:?}"
        );
    }
    assert_eq!(areas.iter().sum::<f64>(), ring);
}

/// Convex quads keep the exact indices the old unconditional arm emitted.
/// Regression for #4579.
#[test]
fn convex_quad_still_uses_the_zero_two_diagonal() {
    let square = vec![
        Point2::new(0.0, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(1.0, 1.0),
        Point2::new(0.0, 1.0),
    ];
    assert_eq!(triangulate_polygon(&square).unwrap(), vec![0, 1, 2, 0, 2, 3]);
    // ... and so does one with a collinear vertex (scores 0, agrees with
    // anything), which is the shape a degenerate profile cap reduces to.
    let flat = vec![
        Point2::new(0.0, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(2.0, 0.0),
        Point2::new(1.0, 1.0),
    ];
    assert_eq!(triangulate_polygon(&flat).unwrap(), vec![0, 1, 2, 0, 2, 3]);
}

#[test]
fn test_triangulate_triangle() {
    let points = vec![
        Point2::new(0.0, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(0.5, 1.0),
    ];

    let indices = triangulate_polygon(&points).unwrap();

    // Triangle should have 3 indices
    assert_eq!(indices.len(), 3);
}

#[test]
fn test_triangulate_insufficient_points() {
    let points = vec![Point2::new(0.0, 0.0), Point2::new(1.0, 0.0)];

    let result = triangulate_polygon(&points);
    assert!(result.is_err());
}

#[test]
fn test_triangulate_square_with_hole() {
    // Outer square: 0-10
    let outer = vec![
        Point2::new(0.0, 0.0),
        Point2::new(10.0, 0.0),
        Point2::new(10.0, 10.0),
        Point2::new(0.0, 10.0),
    ];

    // Inner square (hole): 3-7
    let hole = vec![
        Point2::new(3.0, 3.0),
        Point2::new(7.0, 3.0),
        Point2::new(7.0, 7.0),
        Point2::new(3.0, 7.0),
    ];

    let indices = triangulate_polygon_with_holes(&outer, &[hole]).unwrap();

    // With a hole, we should get more triangles than without
    // The result should have indices for triangles around the hole
    assert!(indices.len() > 6); // More than the 2 triangles for a simple square
    assert_eq!(indices.len() % 3, 0); // Must be a multiple of 3 (triangles)
}

#[test]
fn test_triangulate_with_multiple_holes() {
    // Outer square: 0-20
    let outer = vec![
        Point2::new(0.0, 0.0),
        Point2::new(20.0, 0.0),
        Point2::new(20.0, 20.0),
        Point2::new(0.0, 20.0),
    ];

    // Two holes
    let hole1 = vec![
        Point2::new(2.0, 2.0),
        Point2::new(5.0, 2.0),
        Point2::new(5.0, 5.0),
        Point2::new(2.0, 5.0),
    ];

    let hole2 = vec![
        Point2::new(10.0, 10.0),
        Point2::new(15.0, 10.0),
        Point2::new(15.0, 15.0),
        Point2::new(10.0, 15.0),
    ];

    let indices = triangulate_polygon_with_holes(&outer, &[hole1, hole2]).unwrap();

    assert!(indices.len() > 6);
    assert_eq!(indices.len() % 3, 0);
}

/// `triangulate_polygon_with_holes_refined_bounded`, normal path: the returned
/// vertex list starts with exactly the input vertices (`outer ++ holes`;
/// Steiner points only after them), every index is in range, and — with
/// boundary splits off — every hole-ring constraint edge survives as an
/// edge of the output triangulation (the hole stays a hole).
#[test]
fn test_refined_vertex_layout_and_hole_constraints() {
    let outer = vec![
        Point2::new(0.0, 0.0),
        Point2::new(10.0, 0.0),
        Point2::new(10.0, 10.0),
        Point2::new(0.0, 10.0),
    ];
    let hole = vec![
        Point2::new(3.0, 3.0),
        Point2::new(7.0, 3.0),
        Point2::new(7.0, 7.0),
        Point2::new(3.0, 7.0),
    ];
    let (pts, idx) =
        triangulate_polygon_with_holes_refined_bounded(&outer, std::slice::from_ref(&hole), usize::MAX).unwrap();

    let n_input = outer.len() + hole.len();
    assert!(pts.len() >= n_input, "input vertices must all be present");
    for (i, p) in outer.iter().chain(hole.iter()).enumerate() {
        assert_eq!(
            (pts[i].x, pts[i].y),
            (p.x, p.y),
            "vertex {i} must be the input vertex (outer ++ holes order)"
        );
    }
    assert!(!idx.is_empty());
    assert_eq!(idx.len() % 3, 0);
    assert!(idx.iter().all(|&i| i < pts.len()), "index out of range");

    let mut edges = std::collections::BTreeSet::new();
    for t in idx.chunks_exact(3) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            edges.insert(if a < b { (a, b) } else { (b, a) });
        }
    }
    for k in 0..hole.len() {
        let a = outer.len() + k;
        let b = outer.len() + (k + 1) % hole.len();
        let key = if a < b { (a, b) } else { (b, a) };
        assert!(
            edges.contains(&key),
            "hole-ring constraint edge {key:?} missing from the triangulation"
        );
    }
}

/// `triangulate_polygon_with_holes_refined_bounded`, degenerate path: a fully
/// collinear outer ring is declined by the CDT (its closing constraint
/// passes through the intermediate vertices and cannot be recovered), so the
/// function must bail to the earcut/fan fallback and still return `Ok` with
/// the `outer ++ holes` vertex set and in-range indices. This fallback is
/// independent of the (removed) Ruppert boundary-split path — it fires on
/// the CDT-decline branch before any refinement — so it still needs its own
/// regression coverage under the no-arg signature.
#[test]
fn test_refined_collinear_outer_falls_back() {
    let outer = vec![
        Point2::new(0.0, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(2.0, 0.0),
        Point2::new(3.0, 0.0),
    ];
    let (pts, idx) = triangulate_polygon_with_holes_refined_bounded(&outer, &[], usize::MAX)
        .expect("degenerate input must fall back, not error");
    assert_eq!(pts.len(), outer.len(), "fallback must return the input vertex set");
    for (i, p) in outer.iter().enumerate() {
        assert_eq!((pts[i].x, pts[i].y), (p.x, p.y));
    }
    assert_eq!(idx.len() % 3, 0);
    assert!(idx.iter().all(|&i| i < pts.len()));
}

/// Past the earcut limit, a ring the quality CDT declines is refused; at the
/// limit it still reaches earcut, and an unlimited bound keeps using earcut at
/// any size.
#[test]
fn test_refined_bounded_keeps_large_declined_rings_away_from_earcut() {
    let collinear = |n: usize| (0..n).map(|i| Point2::new(i as f64, 0.0)).collect::<Vec<_>>();
    let limit = EARCUT_FALLBACK_MAX_VERTICES;
    let at = collinear(limit);
    let past = collinear(limit + 1);
    assert!(triangulate_polygon_with_holes_refined_bounded(&at, &[], limit).is_ok());
    assert!(triangulate_polygon_with_holes_refined_bounded(&past, &[], limit).is_err());
    assert!(triangulate_polygon_with_holes_refined_bounded(&past, &[], usize::MAX).is_ok());
    let mut hole = collinear(2);
    hole.push(Point2::new(0.5, 0.5));
    let outer = collinear(limit - 2);
    assert!(
        triangulate_polygon_with_holes_refined_bounded(&outer, std::slice::from_ref(&hole), limit)
            .is_err(),
        "hole vertices count toward the limit"
    );
}

#[test]
fn test_calculate_polygon_normal() {
    // XY plane polygon - normal should be Z
    let points = vec![
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(1.0, 0.0, 0.0),
        Point3::new(1.0, 1.0, 0.0),
        Point3::new(0.0, 1.0, 0.0),
    ];

    let normal = calculate_polygon_normal(&points);
    assert!((normal.z.abs() - 1.0).abs() < 0.001);
}

#[test]
fn test_project_to_2d() {
    // Points on the XY plane
    let points = vec![
        Point3::new(0.0, 0.0, 5.0),
        Point3::new(1.0, 0.0, 5.0),
        Point3::new(1.0, 1.0, 5.0),
        Point3::new(0.0, 1.0, 5.0),
    ];

    let normal = Vector3::new(0.0, 0.0, 1.0);
    let (projected, _, _, _) = project_to_2d(&points, &normal);

    assert_eq!(projected.len(), 4);
    // After projection, all Z values are ignored, and we get 2D coords
}

/// The production input that wedged earcutr 0.5 forever (Revit→Bonsai
/// IFC4X3 door): an `IfcArbitraryProfileDefWithVoids` whose two "voids"
/// are rectangles entirely OUTSIDE the outer boundary (sibling door
/// panels). Bridging an outside ring into the outer loop creates a
/// self-intersecting polygon on which `filter_points` never terminates —
/// one wedged rayon worker natively, a dead WASM worker (geometry-stream
/// stall) in the browser. `safe_earcut` must terminate AND render all
/// three rectangles as separate polygons.
#[test]
fn safe_earcut_terminates_on_outside_voids_and_renders_them() {
    // Captured verbatim from the wedged element (#5222).
    let data = vec![
        0.0, -0.0, 0.0, 83.0, -2325.0, 83.0, -2325.0, -0.0, // outer
        -2620.0, 83.0, -2620.0, -0.0, -2375.0, -0.0, -2375.0, 83.0, // "void" 1 (outside)
        -2326.0, 83.0, -2374.0, 83.0, -2374.0, -0.0, -2326.0, -0.0, // "void" 2 (outside)
    ];
    let holes = vec![4, 8];

    let indices = safe_earcut(&data, &holes, 2).expect("must triangulate");

    // Three disjoint rectangles → 2 triangles each.
    assert_eq!(indices.len(), 18, "3 rects × 2 tris × 3 idx");
    // Each triangle must stay within a single ring's vertex range.
    for tri in indices.chunks_exact(3) {
        let ring = |v: usize| {
            if v < 4 {
                0
            } else if v < 8 {
                1
            } else {
                2
            }
        };
        assert_eq!(ring(tri[0]), ring(tri[1]));
        assert_eq!(ring(tri[1]), ring(tri[2]));
    }
}

/// A genuine contained hole must still subtract (the classification must
/// not break valid profiles).
#[test]
fn safe_earcut_keeps_contained_holes() {
    // 10×10 outer, 2×2 hole in the middle.
    let data = vec![
        0.0, 0.0, 10.0, 0.0, 10.0, 10.0, 0.0, 10.0, // outer
        4.0, 4.0, 4.0, 6.0, 6.0, 6.0, 6.0, 4.0, // hole (CW)
    ];
    let indices = safe_earcut(&data, &[4], 2).expect("must triangulate");
    // A square with a square hole triangulates to 8 triangles.
    assert_eq!(indices.len() / 3, 8);
    // Hole vertices must participate (the hole was not dropped).
    assert!(indices.iter().any(|&i| i >= 4));
}

/// Closing wrap-around duplicates (P0 … P0) and consecutive duplicate
/// vertices must be tolerated, with indices remapped to the caller's
/// original vertex order.
#[test]
fn safe_earcut_drops_duplicate_vertices_and_remaps() {
    let data = vec![
        0.0, 0.0, 10.0, 0.0, 10.0, 0.0, // consecutive duplicate of v1
        10.0, 10.0, 0.0, 10.0, 0.0, 0.0, // closing duplicate of v0
    ];
    let indices = safe_earcut(&data, &[], 2).expect("must triangulate");
    assert_eq!(indices.len() / 3, 2, "a quad → 2 triangles");
    // Remapped indices reference the caller's original positions; the
    // dropped duplicates (2 and 5) must never appear.
    assert!(indices.iter().all(|&i| i != 2 && i != 5 && i < 6));
}

/// Non-finite coordinates are rejected, not hung on.
#[test]
fn safe_earcut_rejects_non_finite() {
    let data = vec![0.0, 0.0, 10.0, f64::NAN, 10.0, 10.0];
    assert!(safe_earcut(&data, &[], 2).is_err());
}

fn dart_3d() -> Vec<Point3<f64>> {
    vec![
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(2.0, 2.0, 0.0),
        Point3::new(4.0, 0.0, 0.0),
        Point3::new(2.0, 10.0, 0.0),
    ]
}

/// GEOM-3 (#7686): the dart winds CCW (+16 about +Z) but the cross product of
/// its first two edges is -Z.
#[test]
fn concave_quad_normal_follows_the_ring_winding() {
    let normal = calculate_polygon_normal(&dart_3d());
    assert!((normal.z - 1.0).abs() < 1e-12, "{normal:?}");
    let mut cw = dart_3d();
    cw.reverse();
    assert!((calculate_polygon_normal(&cw).z + 1.0).abs() < 1e-12);
}

/// PROC-S10 / GEOM-3: the 3D split matches `quad_indices` for every rotation
/// of a concave ring and keeps `0-2` for a convex one.
#[test]
fn quad_split_3d_matches_the_2d_split() {
    let mut ring = dart_3d();
    for _ in 0..4 {
        let flat: Vec<Point2<f64>> = ring.iter().map(|p| Point2::new(p.x, p.y)).collect();
        let want: Vec<u32> = quad_indices(&flat).iter().map(|&i| i as u32).collect();
        assert_eq!(quad_split_3d(&ring).to_vec(), want);
        ring.rotate_left(1);
    }
    let square = [
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(1.0, 0.0, 0.0),
        Point3::new(1.0, 1.0, 0.0),
        Point3::new(0.0, 1.0, 0.0),
    ];
    assert_eq!(quad_split_3d(&square), [0, 1, 2, 0, 2, 3]);
}

/// PROC-S5: a holed face whose triangulation fails is an `Err`, never the
/// fan of its outer ring; the same failure without holes keeps the fan.
#[test]
fn planar_face_with_a_failing_hole_is_an_error_not_a_fan() {
    let outer = vec![
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(10.0, 0.0, 0.0),
        Point3::new(10.0, 10.0, 0.0),
        Point3::new(0.0, 10.0, 0.0),
    ];
    let hole = vec![
        Point3::new(4.0, 4.0, 0.0),
        Point3::new(f64::INFINITY, 4.0, 0.0),
        Point3::new(6.0, 6.0, 0.0),
    ];
    assert!(triangulate_planar_face(&outer, &[hole]).is_err());
    assert_eq!(triangulate_planar_face(&outer, &[]).unwrap().len(), 6);
    assert!(triangulate_planar_face(&outer[..2], &[]).is_err());
}

// ── #7787: hole hygiene in `safe_earcut` ─────────────────────────────────────

/// Two parallel diagonal strips: disjoint rings whose bounding boxes overlap,
/// the shape that costs a pairwise edge test and no more.
fn diagonal_strips(n: usize) -> Vec<Vec<f64>> {
    (0..n)
        .map(|k| {
            let o = k as f64 * 3.0;
            vec![o, 0.0, o + 100.0, 100.0, o + 101.0, 100.0, o + 1.0, 0.0]
        })
        .collect()
}

#[test]
fn hole_pair_work_budget_fails_closed_7787() {
    let strips = diagonal_strips(50);
    let rings: Vec<&[f64]> = strips.iter().map(|r| r.as_slice()).collect();
    let all: Vec<usize> = (0..strips.len()).collect();

    let mut holes = all.clone();
    hole_overlap::settle_holes(&rings, &mut holes, hole_overlap::HOLE_PAIR_WORK_BASE)
        .expect("disjoint strips are fine within the budget");
    assert_eq!(holes, all);

    let mut holes = all;
    let err = hole_overlap::settle_holes(&rings, &mut holes, 100).unwrap_err();
    assert!(err.contains("budget"), "{err}");
}

#[test]
fn settle_holes_drops_duplicates_in_first_seen_order_7787() {
    let a = vec![0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0];
    let a_rotated_reversed = vec![1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    let b = vec![5.0, 5.0, 6.0, 5.0, 6.0, 6.0, 5.0, 6.0];
    let rings: Vec<&[f64]> = vec![&a, &b, &a_rotated_reversed, &b];
    let mut holes = vec![0, 1, 2, 3];
    hole_overlap::settle_holes(&rings, &mut holes, hole_overlap::HOLE_PAIR_WORK_BASE).unwrap();
    assert_eq!(holes, vec![0, 1]);
}

/// A hex-staggered perforated plate: 5,000 64-gon circles at pitch 2.05 r, so
/// every hole's box overlaps its diagonal neighbours' at a corner. Realistic
/// input; it must settle well inside the budget (it did not when every
/// box-overlapping pair was charged `|a| * |b|`).
#[test]
fn perforated_plate_holes_fit_the_work_budget_7787() {
    let (n, segs, pitch) = (5000usize, 64usize, 2.05f64);
    let dy = pitch * 3f64.sqrt() / 2.0;
    let rings: Vec<Vec<f64>> = (0..n)
        .map(|i| {
            let (row, col) = (i / 70, i % 70);
            let cx = col as f64 * pitch + if row % 2 == 1 { pitch / 2.0 } else { 0.0 };
            let cy = row as f64 * dy;
            (0..segs)
                .flat_map(|k| {
                    let t = std::f64::consts::TAU * k as f64 / segs as f64;
                    [cx + t.cos(), cy + t.sin()]
                })
                .collect()
        })
        .collect();
    let slices: Vec<&[f64]> = rings.iter().map(|r| r.as_slice()).collect();
    let mut holes: Vec<usize> = (0..n).collect();
    hole_overlap::settle_holes(&slices, &mut holes, hole_overlap::hole_work_budget(n * segs) / 8)
        .expect("a perforated plate fits an eighth of the budget");
    assert_eq!(holes.len(), n);
}

/// Holes sharing an edge that overlaps by f32-scale noise (mm units) touch;
/// a real overlap of 1 mm is still refused.
#[test]
fn touching_holes_with_rounding_noise_are_not_overlapping_7787() {
    let a = vec![0.0, 0.0, 1000.0, 0.0, 1000.0, 1000.0, 0.0, 1000.0];
    let rect = |x0: f64| vec![x0, 0.0, 2000.0, 0.0, 2000.0, 1000.0, x0, 1000.0];
    for (x0, overlaps) in [(1000.0 - 1e-4, false), (1000.0 - 1e-3, false), (999.0, true)] {
        let b = rect(x0);
        let rings: Vec<&[f64]> = vec![&a, &b];
        let mut holes = vec![0, 1];
        let res = hole_overlap::settle_holes(&rings, &mut holes, hole_overlap::HOLE_PAIR_WORK_BASE);
        assert_eq!(res.is_err(), overlaps, "x0 {x0}: {res:?}");
    }
}

/// Census regression (#7809): a convex ring with collinear corners (the
/// MiniBIM polygonal wall face) must not fan through a zero-area triangle,
/// and every triangle must wind with the ring.
#[test]
fn planar_face_collinear_convex_ring_has_no_degenerate_triangle() {
    let ring = [
        (0.0, 0.0), (0.0, 4.4), (0.3, 4.4), (0.6, 4.4),
        (0.6, 2.85), (0.6, 0.5), (0.6, 0.0), (0.3, 0.0),
    ]
    .map(|(x, z)| Point3::new(x, 0.15, z));
    let idx = triangulate_planar_face(&ring, &[]).unwrap();
    assert_eq!(idx.len(), 18);
    let mut total = 0.0;
    for t in idx.chunks_exact(3) {
        let (a, b, c) = (ring[t[0] as usize], ring[t[1] as usize], ring[t[2] as usize]);
        let area = (b - a).cross(&(c - a)).norm() / 2.0;
        assert!(area > 1e-9, "zero-area triangle {t:?}");
        total += area;
    }
    assert!((total - 0.6 * 4.4).abs() < 1e-9);
    // Same winding as a ring authored the other way round.
    let rev: Vec<_> = ring.iter().rev().cloned().collect();
    let idx_rev = triangulate_planar_face(&rev, &[]).unwrap();
    let n = |i: &[u32], r: &[Point3<f64>]| {
        let t = &i[0..3];
        (r[t[1] as usize] - r[t[0] as usize]).cross(&(r[t[2] as usize] - r[t[0] as usize]))
    };
    assert!(n(&idx, &ring).dot(&n(&idx_rev, &rev)) < 0.0);
}

/// Review of #7826: the duplex IfcSpace floor ring (#2412) ear-clips on the
/// dominant-axis projection through zero-area ears at its collinear corners,
/// which the hygiene pass drops, tearing a closed space open (0 -> 24 open
/// edges). The Newell result has fewer such ears and must be kept; the
/// triangles cover the ring once and every non-degenerate one winds with it.
#[test]
fn planar_face_keeps_the_projection_with_fewer_zero_area_ears() {
    let ring = [
        (0.0, 0.0), (0.0, 1.825000000000012), (1.014399999999986, 1.825000000000008),
        (1.014400000000014, 5.299999999999996), (1.066299999999995, 5.299999999999996),
        (1.930299999999996, 5.299999999999993), (1.965000000000001, 5.299999999999993),
        (1.965, 4.791999999999999), (1.964999999999996, 2.543948821489413),
        (1.964999999999995, 1.679948821489415), (1.964999999999994, 1.517948821489415),
        (1.964999999999993, 0.4780000000000061), (1.964999999999992, 0.0),
        (1.864999999999993, 0.0), (1.000999999999994, 0.0),
    ]
    .map(|(x, y)| Point3::new(x, y, 0.0));
    let n = ring.len();
    let normal = (0..n).fold(Vector3::zeros(), |acc, i| acc + ring[i].coords.cross(&ring[(i + 1) % n].coords));
    let idx = triangulate_planar_face(&ring, &[]).unwrap();
    let held: Vec<usize> = idx.iter().map(|&i| i as usize).collect();
    let axis = axis_earcut(&ring, &calculate_polygon_normal(&ring)).unwrap();
    assert!(
        zero_area_triangles(&ring, &held) < zero_area_triangles(&ring, &axis),
        "kept {} zero-area ears, the axis ear-clip has {}",
        zero_area_triangles(&ring, &held),
        zero_area_triangles(&ring, &axis)
    );
    let mut signed = 0.0;
    for t in idx.chunks_exact(3) {
        let (a, b, c) = (ring[t[0] as usize], ring[t[1] as usize], ring[t[2] as usize]);
        let cross = (b - a).cross(&(c - a));
        let degenerate = cross.norm() <= 1e-9 * normal.norm();
        assert!(degenerate || cross.dot(&normal) > 0.0, "triangle {t:?} winds against the ring");
        signed += cross.dot(&normal) / normal.norm();
    }
    assert!((signed - normal.norm()).abs() < 1e-9, "covers {signed} of {}", normal.norm());
}

#[test]
fn vertical_face_projects_its_hole_in_the_outer_frame_13373() {
    let ring = |x0, z0, x1, z1| {
        [(x0, z0), (x1, z0), (x1, z1), (x0, z1)]
            .map(|(x, z)| Point3::new(x, 12., z))
    };
    let outer = ring(20., -2., 26., 2.);
    let hole = ring(21., -1., 23., 1.);
    let indices = triangulate_planar_face(&outer, &[hole.to_vec()]).unwrap();
    let points = [outer, hole].concat();
    let mut area = 0.0;
    for tri in indices.chunks_exact(3) {
        let [a, b, c] = [tri[0], tri[1], tri[2]].map(|i| points[i as usize]);
        let normal = (b - a).cross(&(c - a));
        assert!(normal.y < 0., "outer winding must be retained");
        area -= 0.5 * normal.y;
    }
    assert_eq!(area, 20.0);
}

#[test]
fn axis_earcut_keeps_winding_far_from_origin() {
    // Clockwise pentagon, twice signed area = -6 (or -600 at 10x / 20 mm wide).
    const BASE: [(f64, f64); 5] = [(1.0, 2.0), (2.0, 3.0), (3.0, 2.0), (3.0, 1.0), (1.0, 1.0)];
    let cases = [
        ("origin", 0.0, 0.0, 1.0),
        ("2^28", (1u64 << 28) as f64, (1u64 << 28) as f64, 1.0),
        ("2^29", (1u64 << 29) as f64, (1u64 << 29) as f64, 1.0),
        ("mm_20mm", 2_600_000_000.0, 1_200_000_000.0, 10.0),
    ];

    for (label, dx, dy, scale) in cases {
        for cw in [true, false] {
            let mut pts2: Vec<(f64, f64)> = BASE
                .iter()
                .map(|&(x, y)| (dx + x * scale, dy + y * scale))
                .collect();
            if !cw {
                pts2.reverse();
            }
            for (axis_name, axis) in [("XY", 0), ("XZ", 1), ("YZ", 2)] {
                let ring: Vec<Point3<f64>> = pts2
                    .iter()
                    .map(|&(u, v)| match axis {
                        0 => Point3::new(u, v, 0.0),
                        1 => Point3::new(u, 0.0, v),
                        _ => Point3::new(0.0, u, v),
                    })
                    .collect();
                let anchored: Vector3<f64> = ring[1..]
                    .windows(2)
                    .map(|w| (w[0] - ring[0]).cross(&(w[1] - ring[0])))
                    .sum();
                let expected_area2 = 6.0 * scale * scale;
                assert!(
                    (anchored.norm() - expected_area2).abs() < 1e-6,
                    "{label} cw={cw} {axis_name}: unexpected ring area {}",
                    anchored.norm()
                );
                let normal = calculate_polygon_normal(&ring);
                assert!(
                    normal.dot(&anchored) > 0.0,
                    "{label} cw={cw} {axis_name}: normal opposes ring"
                );

                let axis_idx = axis_earcut(&ring, &normal).expect("axis_earcut");
                let planar_idx: Vec<usize> = triangulate_planar_face(&ring, &[])
                    .expect("triangulate_planar_face")
                    .into_iter()
                    .map(|i| i as usize)
                    .collect();
                for (entry, idx) in [("axis_earcut", axis_idx), ("triangulate_planar_face", planar_idx)] {
                    assert_eq!(idx.len(), 9, "{entry} {label} cw={cw} {axis_name}");
                    let mut sum = Vector3::zeros();
                    for t in idx.chunks_exact(3) {
                        let cross = (ring[t[1]] - ring[t[0]]).cross(&(ring[t[2]] - ring[t[0]]));
                        assert!(
                            cross.dot(&anchored) > 0.0,
                            "{entry} {label} cw={cw} {axis_name}: triangle {t:?} flipped (cross={cross:?}, anchored={anchored:?})"
                        );
                        sum += cross;
                    }
                    assert!(
                        (sum - anchored).norm() < 1e-6,
                        "{entry} {label} cw={cw} {axis_name}: area sum mismatch"
                    );
                }
            }
        }
    }
}

#[test]
fn axis_earcut_keeps_winding_with_far_first_corner_and_random_rings() {
    let far = (1u64 << 28) as f64;
    let cw_2d = [
        [-far, -far],
        [0.0, 0.0],
        [-0.25, 1.5],
        [5.0, 3.0],
        [2.0, 1.999999940395355224609375],
    ];
    let ccw_2d = [cw_2d[0], cw_2d[4], cw_2d[3], cw_2d[2], cw_2d[1]];

    let lift = |axis_name: &str, pts: &[[f64; 2]]| -> (Vec<Point3<f64>>, usize, usize) {
        match axis_name {
            "XY" => (pts.iter().map(|p| Point3::new(p[0], p[1], 0.0)).collect(), 0, 1),
            "XZ" => (pts.iter().map(|p| Point3::new(p[0], 0.0, p[1])).collect(), 0, 2),
            "YZ" => (pts.iter().map(|p| Point3::new(0.0, p[0], p[1])).collect(), 1, 2),
            _ => unreachable!(),
        }
    };

    for (cw, ring_2d) in [(true, &cw_2d[..]), (false, &ccw_2d[..])] {
        let expected_sign = if cw { -1.0 } else { 1.0 };
        for axis_name in ["XY", "XZ", "YZ"] {
            let (ring, a, b) = lift(axis_name, ring_2d);
            let normal = calculate_polygon_normal(&ring);
            let axis_idx = axis_earcut(&ring, &normal).expect("axis_earcut");
            let planar_idx: Vec<usize> = triangulate_planar_face(&ring, &[])
                .expect("triangulate_planar_face")
                .into_iter()
                .map(|i| i as usize)
                .collect();
            for (entry, idx) in [("axis_earcut", axis_idx), ("triangulate_planar_face", planar_idx)] {
                assert_eq!(idx.len(), 9, "far-first {entry} cw={cw} {axis_name}");
                for t in idx.chunks_exact(3) {
                    let o = geometry_predicates::orient2d(
                        [ring[t[0]][a], ring[t[0]][b]],
                        [ring[t[1]][a], ring[t[1]][b]],
                        [ring[t[2]][a], ring[t[2]][b]],
                    );
                    assert!(
                        o * expected_sign > 0.0,
                        "far-first {entry} cw={cw} {axis_name}: triangle {t:?} flipped (orient2d={o})"
                    );
                }
            }
        }
    }

    // Deterministic random star-shaped integer rings (near zero, shifted by 2^29,
    // and with a far first corner at -(2^27, 2^27)) verified against exact i128 twice-area.
    const DIRS: [(i64, i64); 16] = [
        (-1, -1), (-1, -2), (0, -1), (1, -2),
        (1, -1), (2, -1), (1, 0), (2, 1),
        (1, 1), (1, 2), (0, 1), (-1, 2),
        (-1, 1), (-2, 1), (-1, 0), (-2, -1),
    ];
    let mut state = 0x9e37_79b9_7f4a_7c15_u64;
    let mut next_u64 = || {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        state
    };

    for trial in 0..60usize {
        let k = 5 + (next_u64() % 8) as usize;
        let mut pool: Vec<usize> = (1..16).collect();
        let mut picked = Vec::with_capacity(k);
        picked.push(0);
        for _ in 1..k {
            let idx = (next_u64() % (pool.len() as u64)) as usize;
            picked.push(pool.remove(idx));
        }
        picked.sort_unstable();

        let mut pts_i: Vec<(i64, i64)> = picked
            .iter()
            .map(|&di| {
                let r = 1 + (next_u64() % 20) as i64;
                (DIRS[di].0 * r, DIRS[di].1 * r)
            })
            .collect();
        let shift = match trial % 3 {
            0 => (0_i64, 0_i64),
            1 => (1_i64 << 29, 1_i64 << 29),
            _ => {
                pts_i[0] = (-(1_i64 << 27), -(1_i64 << 27));
                (0_i64, 0_i64)
            }
        };
        for p in &mut pts_i {
            p.0 += shift.0;
            p.1 += shift.1;
        }

        for cw in [false, true] {
            let ordered: Vec<(i64, i64)> = if cw {
                std::iter::once(pts_i[0])
                    .chain(pts_i[1..].iter().rev().copied())
                    .collect()
            } else {
                pts_i.clone()
            };
            let n = ordered.len();
            let exact_area2: i128 = (0..n)
                .map(|i| {
                    let (ax, ay) = ordered[i];
                    let (bx, by) = ordered[(i + 1) % n];
                    (ax as i128) * (by as i128) - (bx as i128) * (ay as i128)
                })
                .sum();
            assert_ne!(exact_area2, 0, "trial={trial} cw={cw}: degenerate ring");
            let expected_sign = if exact_area2 > 0 { 1.0 } else { -1.0 };

            let ring_2d: Vec<[f64; 2]> = ordered.iter().map(|&(x, y)| [x as f64, y as f64]).collect();
            let axis_name = ["XY", "XZ", "YZ"][trial % 3];
            let (ring, a, b) = lift(axis_name, &ring_2d);
            let normal = calculate_polygon_normal(&ring);
            let idx = axis_earcut(&ring, &normal).expect("axis_earcut");
            assert!(
                idx.len() >= 3 && idx.len().is_multiple_of(3),
                "trial={trial} cw={cw} {axis_name}: bad index count {}",
                idx.len()
            );
            let mut strict_count = 0usize;
            for t in idx.chunks_exact(3) {
                let o = geometry_predicates::orient2d(
                    [ring[t[0]][a], ring[t[0]][b]],
                    [ring[t[1]][a], ring[t[1]][b]],
                    [ring[t[2]][a], ring[t[2]][b]],
                );
                assert!(
                    o * expected_sign >= 0.0,
                    "trial={trial} cw={cw} {axis_name}: triangle {t:?} flipped (orient2d={o}, exact={exact_area2})"
                );
                if o * expected_sign > 0.0 {
                    strict_count += 1;
                }
            }
            assert!(strict_count > 0, "trial={trial} cw={cw} {axis_name}: all zero-area");
        }
    }
}

#[test]
fn axis_earcut_extreme_aspect_pentagon_matches_main_ccw() {
    // Coordinates around 2^1000 in X and 2^-122 in Y lie outside [1e-140, 1e140].
    // Power-of-2 scaling would round Y into MIN_POSITIVE and invert the pentagon;
    // returning main's sum keeps every triangle counter-clockwise.
    let sx = 2.0_f64.powi(1000);
    let sy = 2.0_f64.powi(-175);
    let base_y = (1u64 << 53) as f64;
    let ring: Vec<Point3<f64>> = [
        (1.0, 0.0),
        (0.0, -1.0),
        (49.0 / 16.0, 2.0),
        (9.0, 8.0),
        (79.0 / 16.0, 4.0),
    ]
    .into_iter()
    .map(|(a, b)| Point3::new(a * sx, (base_y + b) * sy, 0.0))
    .collect();

    let idx = axis_earcut(&ring, &Vector3::z()).expect("axis_earcut");
    assert_eq!(idx.len(), 9, "5-corner pentagon must emit 3 triangles");
    for t in idx.chunks_exact(3) {
        let (p0, p1, p2) = (ring[t[0]], ring[t[1]], ring[t[2]]);
        let cross = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x);
        assert!(
            cross > 0.0,
            "extreme-aspect pentagon triangle {t:?} flipped clockwise (cross={cross:e})"
        );
    }
}
