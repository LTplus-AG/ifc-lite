// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for the swept-disk rotation-minimising frame. Split out of
//! `disk.rs` so that file stays under the module-size rule.

use super::*;

#[test]
fn rmf_is_constant_on_a_straight_line() {
    // Three collinear samples → tangents identical → frame must not change.
    let pts = vec![
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(1.0, 0.0, 0.0),
        Point3::new(2.0, 0.0, 0.0),
    ];
    let (tangents, perp1s, perp2s) = build_tube_rmf(&pts);
    assert_eq!(tangents.len(), 3);
    for i in 1..3 {
        assert!((tangents[i] - tangents[0]).norm() < 1e-9);
        assert!((perp1s[i] - perp1s[0]).norm() < 1e-9);
        assert!((perp2s[i] - perp2s[0]).norm() < 1e-9);
    }
}

#[test]
fn rmf_does_not_flip_at_sharp_bends() {
    // L-shape (0,0,0) → (1,0,0) → (1,1,0). The previous implementation
    // re-picked `up` per cross-section based on `tangent.x.abs() < 0.9`:
    // at i=0 tangent is +X (|x|=1, picks up=Y) → perp1 = +Z; at i=1 the
    // midpoint tangent is (1/√2, 1/√2, 0) (|x|≈0.71 < 0.9, picks up=X)
    // → perp1 = -Z. The sign flip mirrors the cross-section ring and
    // produces a twisted/flat-ribbon tube. RMF must propagate +Z through.
    let pts = vec![
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(1.0, 0.0, 0.0),
        Point3::new(1.0, 1.0, 0.0),
    ];
    let (_, perp1s, _) = build_tube_rmf(&pts);
    assert_eq!(perp1s.len(), 3);
    for (i, p) in perp1s.iter().enumerate() {
        assert!(
            p.z > 0.5,
            "perp1 at i={i} flipped or rotated out of +Z half-space: {p:?}"
        );
    }
}

#[test]
fn rmf_handles_degenerate_inputs() {
    let empty: Vec<Point3<f64>> = Vec::new();
    let (t, p1, p2) = build_tube_rmf(&empty);
    assert!(t.is_empty() && p1.is_empty() && p2.is_empty());

    let single = vec![Point3::new(0.0, 0.0, 0.0)];
    let (t, p1, p2) = build_tube_rmf(&single);
    assert!(t.is_empty() && p1.is_empty() && p2.is_empty());
}

fn assert_all_finite(label: &str, tangents: &[Vector3<f64>], perp1s: &[Vector3<f64>], perp2s: &[Vector3<f64>]) {
    for (i, v) in tangents.iter().enumerate() {
        assert!(
            v.x.is_finite() && v.y.is_finite() && v.z.is_finite(),
            "{label}: tangents[{i}] is not finite: {v:?}"
        );
    }
    for (i, v) in perp1s.iter().enumerate() {
        assert!(
            v.x.is_finite() && v.y.is_finite() && v.z.is_finite(),
            "{label}: perp1s[{i}] is not finite: {v:?}"
        );
    }
    for (i, v) in perp2s.iter().enumerate() {
        assert!(
            v.x.is_finite() && v.y.is_finite() && v.z.is_finite(),
            "{label}: perp2s[{i}] is not finite: {v:?}"
        );
    }
}

// #5191: a duplicate LEADING point — curve_points[0] == curve_points[1] — is
// the issue's own reproduction. `(curve_points[1] - curve_points[0])` at i=0
// is a zero vector; without the dedupe, `.normalize()` yields NaN there and
// the RMF guard at every later `i` reads that NaN as "nearly parallel" and
// latches it into every remaining tangent/perp1/perp2.
#[test]
fn rmf_duplicate_leading_point_is_finite() {
    let pts = vec![
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(1.0, 0.0, 0.0),
        Point3::new(2.0, 0.0, 0.0),
    ];
    let (tangents, perp1s, perp2s) = build_tube_rmf(&pts);
    assert_eq!(tangents.len(), 4);
    assert_all_finite("duplicate leading point", &tangents, &perp1s, &perp2s);
    // The duplicated leading point has nothing to differ against on its own;
    // it should inherit the direction resolved at the next distinct point.
    assert!((tangents[0] - tangents[1]).norm() < 1e-9);
}

// A duplicate point in the MIDDLE of the directrix hits the `else` branch
// (central difference: `curve_points[i + 1] - curve_points[i - 1]`), a
// different code path from the `i == 0`/`i == n - 1` branches the leading
// and trailing cases exercise. A single duplicated PAIR in the interior is
// NOT enough to zero that formula — it differences points two apart, so it
// skips straight over a lone repeated point and stays finite (verified: this
// test originally used a duplicate pair and passed even with the dedupe
// fix reverted, which was a false-negative mutation result — it wasn't
// exercising the hazard it claimed to). What DOES zero the central-difference
// is a RUN of (at least) three consecutive identical points: for the middle
// one, both `i - 1` and `i + 1` land on the same repeated coordinate, so
// their difference is exactly zero. Three repeated directrix points in a row
// is a real authoring pattern (e.g. two composite-curve segment boundaries
// both landing on the same shared vertex).
#[test]
fn rmf_duplicate_middle_point_is_finite() {
    let pts = vec![
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(1.0, 0.0, 0.0),
        Point3::new(1.0, 0.0, 0.0),
        Point3::new(1.0, 0.0, 0.0),
        Point3::new(2.0, 0.0, 0.0),
    ];
    let (tangents, perp1s, perp2s) = build_tube_rmf(&pts);
    assert_eq!(tangents.len(), 5);
    assert_all_finite("duplicate middle point", &tangents, &perp1s, &perp2s);
}

// A duplicate TRAILING point exercises the `i == n - 1` branch:
// `curve_points[i] - curve_points[i - 1]` is zero when the last two samples
// coincide.
#[test]
fn rmf_duplicate_trailing_point_is_finite() {
    let pts = vec![
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(1.0, 0.0, 0.0),
        Point3::new(2.0, 0.0, 0.0),
        Point3::new(2.0, 0.0, 0.0),
    ];
    let (tangents, perp1s, perp2s) = build_tube_rmf(&pts);
    assert_eq!(tangents.len(), 4);
    assert_all_finite("duplicate trailing point", &tangents, &perp1s, &perp2s);
    // The duplicated trailing point has nothing to differ against on its
    // own; it should inherit the direction resolved at the previous distinct
    // point.
    assert!((tangents[3] - tangents[2]).norm() < 1e-9);
}

// #13211: a retracing path (A, B, A) has distinct consecutive points, so the
// dedupe keeps all three, but at B the central difference `A - A` is zero.
// The turnaround takes the incoming leg's direction instead of NaN. The same
// holds mid-path, and when the turnaround point is itself duplicated.
#[test]
fn rmf_retracing_polyline_is_finite() {
    let a = [0., 0., 0.];
    let b = [5., 0., 0.];
    let c = [0., 5., 0.];
    for (path, turn) in [
        (vec![a, b, a], 1),
        (vec![a, b, a, c], 1),
        (vec![c, a, b, a], 2),
        (vec![a, b, b, a], 1),
    ] {
        let pts: Vec<_> = path.iter().map(|&p| Point3::from(p)).collect();
        let (tangents, perp1s, perp2s) = build_tube_rmf(&pts);
        assert_eq!(tangents.len(), pts.len());
        assert_all_finite("retracing polyline", &tangents, &perp1s, &perp2s);
        let turn_tangent = tangents[turn];
        assert!((turn_tangent - Vector3::x()).norm() < 1e-12, "{path:?}: {turn_tangent:?}");

        for miter in [false, true] {
            let mut mesh = polyline_mesh(&path, Some(0.05), miter);
            assert!(mesh.triangle_count() > 0);
            crate::calculate_normals(&mut mesh);
            assert!(
                mesh.positions.iter().chain(&mesh.normals).all(|v| v.is_finite()),
                "{path:?} (miter {miter}): non-finite vertex or normal"
            );
        }
    }
}

// No-regression pin: a normal directrix with no duplicate points must
// produce byte-for-byte the same tangents/perp1/perp2 the pre-fix
// implementation produced, so the dedupe path cannot be silently changing
// good input. Values below were computed against `build_tube_rmf` on
// `upstream/main` before this fix (a straight X-axis directrix has a
// trivially checkable closed form: tangent = +X everywhere, perp1/perp2
// orthonormal and constant since there's no bend).
#[test]
fn rmf_no_duplicates_matches_pre_fix_geometry() {
    let pts = vec![
        Point3::new(0.0, 0.0, 0.0),
        Point3::new(1.0, 0.0, 0.0),
        Point3::new(2.0, 0.0, 0.0),
        Point3::new(3.0, 0.0, 0.0),
    ];
    let (tangents, perp1s, perp2s) = build_tube_rmf(&pts);
    assert_eq!(tangents.len(), 4);
    assert_all_finite("no duplicates", &tangents, &perp1s, &perp2s);
    for t in &tangents {
        assert!((t - Vector3::new(1.0, 0.0, 0.0)).norm() < 1e-9, "{t:?}");
    }
    // perp1/perp2 must stay constant (no bends to rotate the frame) and
    // orthonormal to the tangent.
    for i in 1..4 {
        assert!((perp1s[i] - perp1s[0]).norm() < 1e-9);
        assert!((perp2s[i] - perp2s[0]).norm() < 1e-9);
    }
    assert!(perp1s[0].dot(&tangents[0]).abs() < 1e-9);
    assert!(perp2s[0].dot(&tangents[0]).abs() < 1e-9);
    assert!((perp1s[0].norm() - 1.0).abs() < 1e-9);
    assert!((perp2s[0].norm() - 1.0).abs() < 1e-9);

    // Also pin the built mesh's vertex count and a sampled position, so a
    // future change to either `build_tube_rmf` or `build_tube` can't
    // silently alter ordinary (duplicate-free) geometry.
    let segments = 24;
    let (positions, _indices) = build_tube(&pts, 0.1, None, segments);
    // 4 rings of `segments` outer-wall vertices, plus a centre point for each
    // of the two end caps (a rod, no bore): 3 * (4 * 24 + 2).
    assert_eq!(positions.len(), 3 * (4 * segments + 2));
    // First ring, first vertex: centred at (0,0,0), offset by radius along
    // perp1 (theta = 0 => cos=1, sin=0).
    let expected = Point3::new(0.0, 0.0, 0.0) + perp1s[0] * 0.1;
    assert!((positions[0] as f64 - expected.x).abs() < 1e-6, "{}", positions[0]);
    assert!((positions[1] as f64 - expected.y).abs() < 1e-6, "{}", positions[1]);
    assert!((positions[2] as f64 - expected.z).abs() < 1e-6, "{}", positions[2]);
}

// #5191 review: `build_tube_rmf` has two callers (swept disk and surface-curve
// sweeps), so the gate that keeps NaN out of the frame is a shared helper.
#[test]
fn directrix_gate_refuses_non_finite_and_empty_extent() {
    let p = |x: f64| Point3::new(x, 0.0, 0.0);
    assert!(directrix_is_sweepable(&[p(0.0), p(f64::NAN)]).is_err());
    assert!(directrix_is_sweepable(&[p(f64::INFINITY), p(1.0)]).is_err());
    assert!(!directrix_is_sweepable(&[p(0.0), p(0.0), p(0.0)]).unwrap());
    assert!(!directrix_is_sweepable(&[p(0.0)]).unwrap());
    assert!(directrix_is_sweepable(&[p(0.0), p(0.0), p(1.0)]).unwrap());
}

const CORNER_FIXTURE: &str = include_str!("../../../tests/fixtures/swept_disk_miter_corner.ifc");

fn corner_fixture_mesh(content: &str) -> Mesh {
    let mut decoder = EntityDecoder::with_index(content, ifc_lite_core::build_entity_index(content));
    let router = crate::GeometryRouter::with_units(content, &mut decoder);
    let element = decoder.decode_by_id(37).unwrap();
    router.process_element(&element, &mut decoder).unwrap()
}

fn assert_paired(mesh: &Mesh) {
    use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
    assert!(EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::Reject).strictly_paired());
}

fn assert_swept_volume(mesh: &Mesh, path_length: f64, bore: f64) {
    // The projected section is the regular 24-gon used at Medium quality.
    // The signed axial shifts of each bisector cut average to zero.
    let section_area = 12.0 * (std::f64::consts::TAU / 24.0).sin() * (0.1_f64.powi(2) - bore.powi(2));
    let expected = section_area * path_length;
    let volume = crate::mesh_check::signed_volume(mesh);
    assert!((volume - expected).abs() < 1e-6, "signed volume {volume:.6}, expected {expected:.6}");
}

#[test]
fn swept_disk_polyline_legs_keep_full_radius_at_a_miter() {
    let mesh = corner_fixture_mesh(CORNER_FIXTURE);
    assert_swept_volume(&mesh, 10.0, 0.0);
    assert_paired(&mesh);
    assert_fixture_sound(CORNER_FIXTURE, Overlap::Never);

    // Intersect the first leg at its midpoint. It spans [-0.1, 0.1] along Y.
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let at = |i: u32| &mesh.positions[i as usize * 3..][..3];
    for tri in mesh.indices.chunks_exact(3) {
        for (a, b) in [(tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])] {
            let (a, b) = (at(a), at(b));
            if (a[0] < 2.5) != (b[0] < 2.5) {
                let t = (2.5 - f64::from(a[0])) / f64::from(b[0] - a[0]);
                let y = f64::from(a[1]) + t * f64::from(b[1] - a[1]);
                min_y = min_y.min(y);
                max_y = max_y.max(y);
            }
        }
    }
    assert!((min_y + 0.1).abs() < 1e-6 && (max_y - 0.1).abs() < 1e-6, "{min_y}..{max_y}");
}

#[test]
fn swept_disk_hollow_indexed_polycurve_keeps_both_radii_at_a_miter() {
    let fixture = CORNER_FIXTURE
        .replace(
            "#30=IFCPOLYLINE((#27,#28,#29));",
            "#39=IFCCARTESIANPOINTLIST3D(((0.,0.,2.),(5.,0.,2.),(5.,5.,2.)));
\
             #30=IFCINDEXEDPOLYCURVE(#39,(IFCLINEINDEX((1,2,3))),.F.);",
        )
        .replace("#30,0.1,$,$,$", "#30,0.1,0.07,$,$");
    let mesh = corner_fixture_mesh(&fixture);
    assert_swept_volume(&mesh, 10.0, 0.07);
    assert_paired(&mesh);
    assert_fixture_sound(&fixture, Overlap::Never);
}

#[test]
fn swept_disk_trimmed_composite_miter_fits_unequal_legs() {
    let fixture = CORNER_FIXTURE
        .replace(
            "#30=IFCPOLYLINE((#27,#28,#29));",
            "#39=IFCPOLYLINE((#27,#28));
\
             #40=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#39);
\
             #41=IFCPOLYLINE((#28,#29));
\
             #42=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.T.,#41);
\
             #30=IFCCOMPOSITECURVE((#40,#42),.F.);",
        )
        .replace("#30,0.1,$,$,$", "#30,0.1,$,0.97,1.5");
    let mesh = corner_fixture_mesh(&fixture);
    // A 100 mm axial miter fits the 150 mm first leg, even though it uses
    // more than half of it. The other end of that leg has an orthogonal cap.
    assert_swept_volume(&mesh, 2.65, 0.0);
    assert_paired(&mesh);
    assert_fixture_sound(&fixture, Overlap::Never);
}

#[test]
fn swept_disk_closed_polygon_has_one_miter_ring_at_the_seam() {
    let fixture = CORNER_FIXTURE.replace(
        "#30=IFCPOLYLINE((#27,#28,#29));",
        "#39=IFCCARTESIANPOINT((0.,5.,2.));
#30=IFCPOLYLINE((#27,#28,#29,#39,#27));",
    );
    let mesh = corner_fixture_mesh(&fixture);
    assert_swept_volume(&mesh, 20.0, 0.0);
    assert_eq!(mesh.positions.len() / 3, 4 * 24);
    assert_paired(&mesh);
    assert_fixture_sound(&fixture, Overlap::Never);
}

#[test]
fn swept_disk_near_reversal_has_a_bounded_joint() {
    let fixture = CORNER_FIXTURE.replace("(5.0,5.0,2.0)", "(0.0,0.01,2.0)");
    let mesh = corner_fixture_mesh(&fixture);
    assert!(mesh.triangle_count() > 0);
    assert!(mesh.positions.iter().chain(&mesh.normals).all(|v| v.is_finite()));
    let cos_half = ((0.01_f64 / 5.).atan() / 2.).sin();
    let expected = 5. + 0.1 * 4. * (1. - cos_half * cos_half).sqrt();
    let max_x = mesh.positions.chunks_exact(3).map(|v| f64::from(v[0])).fold(f64::NEG_INFINITY, f64::max);
    assert!((max_x - expected).abs() < 1e-6, "{max_x:.9} vs {expected:.9}");
    // Ring 3 is the corner, after a full and a projected ring on the leg.
    let corner_y = f64::from(mesh.positions[(4 * 24 - 6) * 3 + 1]).abs();
    assert!((corner_y - 0.4 * cos_half).abs() < 1e-6, "{corner_y:.9}");
    assert_paired(&mesh);
    assert_fixture_sound(&fixture, Overlap::BetweenLegs);
}

fn polyline_mesh(points: &[[f64; 3]], bore: Option<f64>, miter: bool) -> Mesh {
    let points: Vec<_> = points.iter().map(|&p| Point3::from(p)).collect();
    let (positions, indices) = mesh::build_tube_along(&points, None, 0.1, bore, 24, miter, &[]);
    Mesh {
        positions,
        indices,
        ..Mesh::new()
    }
}

fn assert_ring_radius(
    mesh: &Mesh,
    ring: usize,
    centre: Point3<f64>,
    tangent: Vector3<f64>,
    radius: f64,
) {
    for v in mesh.positions.chunks_exact(3).skip(ring * 24).take(24) {
        let delta = Point3::new(v[0].into(), v[1].into(), v[2].into()) - centre;
        let projected = (delta - tangent * delta.dot(&tangent)).norm();
        assert!(
            (projected - radius).abs() < 2e-6,
            "ring {ring}: projected radius {projected:.6}, expected {radius:.6}"
        );
    }
}

#[test]
fn swept_disk_collinear_stations_do_not_change_corner_radius() {
    let mesh = polyline_mesh(
        &[
            [0., 0., 0.],
            [4.99, 0., 0.],
            [4.99, 0., 0.],
            [5., 0., 0.],
            [5., 5., 0.],
        ],
        None,
        true,
    );
    assert_swept_volume(&mesh, 10., 0.);
    assert_eq!(mesh.positions.len() / 3, 3 * 24 + 2);
    assert_ring_radius(&mesh, 1, Point3::new(5., 0., 0.), Vector3::x(), 0.1);
    assert_paired(&mesh);
}

#[test]
fn swept_disk_parallel_cuts_keep_the_full_annulus() {
    let mesh = polyline_mesh(
        &[[0., 0., 0.], [5., 0., 0.], [5., 0.15, 0.], [10., 0.15, 0.]],
        Some(0.07),
        true,
    );
    for (i, y) in [(1, 0.), (2, 0.15)] {
        let centre = Point3::new(5., y, 0.);
        assert_ring_radius(&mesh, i, centre, Vector3::y(), 0.1);
        assert_ring_radius(&mesh, 4 + i, centre, Vector3::y(), 0.07);
    }
    assert_swept_volume(&mesh, 10.15, 0.07);
    assert_paired(&mesh);
}

#[test]
fn swept_disk_crossing_cuts_confine_taper_to_the_joints() {
    let points = [[0., 0., 0.], [5., 0., 0.], [5., 0.05, 0.], [5.05, 5., 0.]];
    let u_turn = [[0., 0., 0.], [5., 0., 0.], [5., 0.12, 0.], [0., 0.12, 0.]];
    for points in [points, u_turn] {
        let a = Point3::from(points[0]);
        let b = Point3::from(points[1]);
        let c = Point3::from(points[2]);
        let d = Point3::from(points[3]);
        let length = (b - a).norm() + (c - b).norm() + (d - c).norm();
        for bore in [None, Some(0.07_f64)] {
            let mesh = polyline_mesh(&points, bore, true);
            let volume = crate::mesh_check::signed_volume(&mesh);
            let expected = 12.
                * (std::f64::consts::TAU / 24.).sin()
                * (0.01 - bore.unwrap_or(0.).powi(2))
                * length;
            // A limited cut keeps its reduced section until a transverse plane
            // past its reach, so the joints lose a few centimetres of section:
            // 0.0009 m3 at the crank, 0.0034 m3 at the U-turn.
            let bound = if points == u_turn { 0.004 } else { 0.002 };
            assert!((volume - expected).abs() < bound, "{points:?} {bore:?}: volume {volume:.6}, expected {expected:.6}");
            let rings = if bore.is_some() { mesh.vertex_count() / 48 } else { (mesh.vertex_count() - 2) / 24 };
            let centre = |ring: usize| {
                let sum: Vector3<f64> = mesh.positions[ring * 72..(ring + 1) * 72]
                    .chunks_exact(3)
                    .map(|v| Vector3::new(v[0].into(), v[1].into(), v[2].into()))
                    .sum();
                Point3::from(sum / 24.)
            };
            let full = |ring: usize, tangent: Vector3<f64>, radius: f64| {
                let base = centre(ring % rings);
                mesh.positions[ring * 72..(ring + 1) * 72].chunks_exact(3).all(|v| {
                    let delta = Point3::new(v[0].into(), v[1].into(), v[2].into()) - base;
                    ((delta - tangent * delta.dot(&tangent)).norm() - radius).abs() < 2e-6
                })
            };
            // Find the full section within 0.1 m of each corner. The shallow
            // crank joint already has full radius and needs no extra ring.
            for (end, tangent, at_joint) in [
                (b, (b - a).normalize(), false),
                (c, (d - c).normalize(), points != u_turn),
            ] {
                let found = (0..rings).any(|ring| {
                    let offset = centre(ring) - end;
                    offset.norm() < 0.1
                        && (offset.norm() > 0.01 || at_joint)
                        && offset.cross(&tangent).norm() < 1e-6
                        && full(ring, tangent, 0.1)
                        && bore.is_none_or(|inner| full(rings + ring, tangent, inner))
                });
                assert!(found, "{points:?} {bore:?}: no full section next to {end}");
            }
            assert_paired(&mesh);
        }
    }
}

fn assert_no_wall_crossings(mesh: &Mesh) {
    use crate::kernel::tritri::{tri_tri_intersection, TriTri};
    let triangles: Vec<_> = mesh
        .indices
        .chunks_exact(3)
        .map(|tri| {
            let vertices = std::array::from_fn(|i| {
                let k = tri[i] as usize * 3;
                std::array::from_fn(|j| f64::from(mesh.positions[k + j]))
            });
            (tri, vertices)
        })
        .collect();
    for (i, (a, ta)) in triangles.iter().enumerate() {
        for (j, (b, tb)) in triangles.iter().enumerate().take(i) {
            if !a.iter().any(|v| b.contains(v)) {
                assert!(
                    !matches!(tri_tri_intersection(ta, tb), TriTri::Segment(_)),
                    "triangles {i} and {j} cross"
                );
            }
        }
    }
}

#[test]
fn swept_disk_short_reversal_uses_a_local_limit() {
    let a = [0., 0., 0.];
    let b = [5., 0., 0.];
    let c = [4.8, 0.01, 0.];
    let d = [4.8, 4., 0.];
    let e = [0., 4., 0.];
    for (path, limited) in [
        (vec![a, b, c], vec![a, c]),
        (vec![a, b, c, d, e, a], vec![a, c, d, e, a]),
    ] {
        let mesh = polyline_mesh(&path, None, true);
        assert_no_wall_crossings(&mesh);
        assert_paired(&mesh);
        let expected = polyline_mesh(&limited, None, true);
        assert_eq!(mesh.positions.len(), expected.positions.len());
        let first = Point3::from(limited[0]);
        let second = Point3::from(limited[1]);
        assert_ring_radius(&mesh, 1, second, (second - first).normalize(), 0.1);
        let length = limited
            .windows(2)
            .map(|p| (Point3::from(p[1]) - Point3::from(p[0])).norm())
            .sum();
        assert_swept_volume(&mesh, length, 0.);
    }
}

#[test]
fn swept_disk_exact_reversal_keeps_visible_capped_runs() {
    let a = [0., 0., 0.];
    let b = [5., 0., 0.];
    let c = [0., 5., 0.];
    let d = [-5., 5., 0.];
    let e = [-5., 0., 0.];
    // The out-and-back trace alone represents one cylinder. If it has
    // other legs, each run still contributes its nominal signed volume.
    for (path, length, rings) in [
        (vec![a, b, a], 5., 2),
        (vec![a, b, a, c], 15., 5),
        (vec![a, b, a, c, d, e, a], 30., 6),
    ] {
        let mesh = polyline_mesh(&path, None, true);
        assert_eq!(
            mesh.positions.len() / 3,
            rings * 24 + if rings == 5 { 4 } else { 2 }
        );
        assert_swept_volume(&mesh, length, 0.);
    }
}

#[test]
fn swept_disk_nonplanar_loop_coalesces_its_seam() {
    let a = [0., 0., 0.];
    let mid = [2.5, 0., 0.];
    let b = [5., 0., 0.];
    let c = [5., 5., 1.];
    let d = [0., 5., 3.];
    let e = [-1., 2., 1.];
    let points = [mid, b, c, d, e, a, mid];
    let mesh = polyline_mesh(&points, Some(0.07), true);
    assert_eq!(mesh.positions.len() / 3, 2 * 5 * 24);
    assert_paired(&mesh);
    assert_no_wall_crossings(&mesh);
    let length: f64 = points
        .windows(2)
        .map(|p| (Point3::from(p[1]) - Point3::from(p[0])).norm())
        .sum();
    let volume = crate::mesh_check::signed_volume(&mesh);
    let expected = 12. * (std::f64::consts::TAU / 24.).sin() * (0.01 - 0.07_f64.powi(2)) * length;
    assert!(
        (volume - expected).abs() < expected * 0.002,
        "{volume:.6} vs {expected:.6}"
    );
}

#[test]
fn swept_disk_miter_radius_at_60_and_135_degrees() {
    for degrees in [60_f64, 135.] {
        let (sin, cos) = degrees.to_radians().sin_cos();
        let mesh = polyline_mesh(
            &[[0., 0., 0.], [5., 0., 0.], [5. + 5. * cos, 5. * sin, 0.]],
            None,
            true,
        );
        let centre = Point3::new(5., 0., 0.);
        assert_ring_radius(&mesh, 1, centre, Vector3::x(), 0.1);
        assert_ring_radius(&mesh, 1, centre, Vector3::new(cos, sin, 0.), 0.1);
        assert_swept_volume(&mesh, 10., 0.);
        assert_paired(&mesh);
    }
}

#[path = "disk_sweep_checks.rs"]
mod checks;
use checks::{assert_sound, Overlap, Sweep};

fn assert_path_sound(path: &[[f64; 3]], bore: Option<f64>, overlap: Overlap) {
    let points: Vec<_> = path.iter().map(|&p| Point3::from(p)).collect();
    assert_sound(Sweep { points: &points, arcs: &[], radius: 0.1, bore }, overlap);
}

fn lower_fixture(content: &str) -> SweptDiskPlan {
    let mut decoder = EntityDecoder::new(content);
    let entity = decoder.decode_by_id(31).unwrap();
    SweptDiskSolidProcessor::new(IfcSchema::new())
        .lower(&entity, &mut decoder, TessellationQuality::Medium)
        .unwrap()
        .unwrap()
}

fn assert_fixture_sound(content: &str, overlap: Overlap) {
    let plan = lower_fixture(content);
    assert!(plan.miter_chords);
    let sweep = Sweep {
        points: &plan.curve_points,
        arcs: &plan.arc_tangents,
        radius: plan.radius,
        bore: plan.inner_radius,
    };
    assert_sound(sweep, overlap);
}

// #11444: a locally tapered leg builds its outer wall and bore in common
// transverse planes, so the bore stays inside the wall.
#[test]
fn swept_disk_hollow_taper_keeps_its_bore_inside_the_wall() {
    let path = [[0., 0., 0.], [5., 0., 0.], [5., 0.043, 0.], [5.01, 3., 0.]];
    assert_path_sound(&path, Some(0.07), Overlap::BetweenLegs);
}

// #11444: limiting one cut rechecks the legs that share it.
#[test]
fn swept_disk_adjacent_nonplanar_cuts_keep_outward_walls() {
    let path = [
        [0., 3., 0.],
        [0., 0., 0.],
        [0.04, 0., 0.],
        [0.04, 0.04, 0.],
        [0.08, 0.04, 0.004],
        [0.08, 0.1, 0.007],
        [2., 0.11, 0.018],
    ];
    for bore in [None, Some(0.07)] {
        assert_path_sound(&path, bore, Overlap::BetweenLegs);
    }
}

// #11444: interior stations of an authored arc keep the section normal to
// its evaluated tangent; only real corners are mitred.
#[test]
fn swept_disk_indexed_semicircle_keeps_tangent_sections() {
    let fixture = CORNER_FIXTURE
        .replace(
            "#30=IFCPOLYLINE((#27,#28,#29));",
            "#39=IFCCARTESIANPOINTLIST3D(((0.002006,0.,0.),(0.,0.002006,0.),(-0.002006,0.,0.)));
             #30=IFCINDEXEDPOLYCURVE(#39,(IFCARCINDEX((1,2,3))),.F.);",
        )
        .replace("#30,0.1,$,$,$", "#30,0.002,$,$,$");
    assert_fixture_sound(&fixture, Overlap::Never);
}

// #11444: a capped 160 degree corner restores the full section next to the
// joint instead of tapering both 5 m legs.
#[test]
fn swept_disk_capped_corner_tapers_only_near_the_joint() {
    let (sin, cos) = 160_f64.to_radians().sin_cos();
    let path = [[0., 0., 0.], [5., 0., 0.], [5. + 5. * cos, 5. * sin, 0.]];
    let mesh = polyline_mesh(&path, None, true);
    let centre = Point3::new(5., 0., 0.);
    let near = mesh
        .positions
        .chunks_exact(72)
        .position(|ring| {
            let x = ring.chunks_exact(3).map(|v| f64::from(v[0])).sum::<f64>() / 24.;
            (4. ..4.9).contains(&x)
        })
        .expect("a full ring between the leg and the joint");
    let ring_x = f64::from(mesh.positions[near * 72]);
    assert_ring_radius(&mesh, near, Point3::new(ring_x, 0., 0.), Vector3::x(), 0.1);
    assert!((centre.x - ring_x) < 0.5);
    assert_path_sound(&path, None, Overlap::BetweenLegs);
}

// The soundness checks over every path the miter tests above exercise.
#[test]
fn swept_disk_regression_paths_are_sound() {
    let (sin, cos) = 60_f64.to_radians().sin_cos();
    let (sin2, cos2) = 135_f64.to_radians().sin_cos();
    let open: &[&[[f64; 3]]] = &[
        &[[0., 0., 0.], [4.99, 0., 0.], [4.99, 0., 0.], [5., 0., 0.], [5., 5., 0.]],
        &[[0., 0., 0.], [5., 0., 0.], [5., 0.15, 0.], [10., 0.15, 0.]],
        &[[0., 0., 0.], [5., 0., 0.], [5. + 5. * cos, 5. * sin, 0.]],
        &[[0., 0., 0.], [5., 0., 0.], [5. + 5. * cos2, 5. * sin2, 0.]],
        &[[2.5, 0., 0.], [5., 0., 0.], [5., 5., 1.], [0., 5., 3.], [-1., 2., 1.], [0., 0., 0.], [2.5, 0., 0.]],
        // A short reversal skips its vertex, leaving no fold.
        &[[0., 0., 0.], [5., 0., 0.], [4.8, 0.01, 0.]],
        &[[0., 0., 0.], [5., 0., 0.], [4.8, 0.01, 0.], [4.8, 4., 0.], [0., 4., 0.], [0., 0., 0.]],
    ];
    let folded: &[&[[f64; 3]]] = &[
        &[[0., 0., 0.], [5., 0., 0.], [5., 0.05, 0.], [5.05, 5., 0.]],
        &[[0., 0., 0.], [5., 0., 0.], [5., 0.12, 0.], [0., 0.12, 0.]],
        &[[0., 0., 0.], [5., 0., 0.], [0., 0., 0.]],
        &[[0., 0., 0.], [5., 0., 0.], [0., 0., 0.], [0., 5., 0.]],
        &[[0., 0., 0.], [5., 0., 0.], [0., 0., 0.], [0., 5., 0.], [-5., 5., 0.], [-5., 0., 0.], [0., 0., 0.]],
        &[[0.055, 0., 0.006], [1., 1., 0.05], [0., 2., -0.6], [-0.4, 1., 0.3], [0., 0., 0.], [0.055, 0., 0.006]],
    ];
    for bore in [None, Some(0.07)] {
        for path in open {
            assert_path_sound(path, bore, Overlap::Never);
        }
        for path in folded {
            assert_path_sound(path, bore, Overlap::BetweenLegs);
        }
    }
    for fixture in [arc_short_reversal_fixture(), stirrup_helix_fixture(2, 4.6), stirrup_helix_fixture(60, 1.275)] {
        assert_fixture_sound(&fixture, Overlap::Never);
    }
}

// #15901: rounding gaps at composite/polyline joints produce sound,
// crossing-free outer and bore walls.
#[test]
fn swept_disk_rounding_gap_paths_are_sound() {
    let paths: &[&[[f64; 3]]] = &[
        // Out-of-plane rounding gap at a 90-degree corner (radius 0.1, gap 1e-4).
        &[[0., 0., 0.], [5., 0., 0.], [5., 0., 1e-4], [5., 5., 1e-4]],
        // Adjacent gaps within three gap widths of each other.
        &[[0., 0., 0.], [5., 0., 0.], [5.00002, 0.00003, 0.], [5.00001, 0.00007, 0.], [5., 5., 0.]],
        // Closed square with a rounding gap at the closing corner.
        &[[0., 0.00004, 0.], [0.00004, 0., 0.], [5., 0., 0.], [5., 5., 0.], [0., 5., 0.], [0., 0.00004, 0.]],
    ];
    for bore in [None, Some(0.07)] {
        for path in paths {
            assert_path_sound(path, bore, Overlap::Never);
        }
    }
}

// A line that doubles back 20 mm over 19 mm arc chords is too long to skip,
// and limiting its corners folds the arc chords' tapers: the run is swept
// again without arc tangents, like the polyline through the same samples.
#[test]
fn swept_disk_folding_arc_run_sweeps_as_polyline_corners() {
    let plan = lower_fixture(&stirrup_helix_fixture(3, 20.));
    let build = |arcs| miter::MiterSections::build(&plan.curve_points, plan.radius, arcs, checks::SEGMENTS);
    let (runs, plain) = (build(&plan.arc_tangents), build(&[]));
    assert_eq!(runs.len(), plain.len());
    for (run, plain) in runs.iter().zip(&plain) {
        assert_eq!((&run.points, &run.axes), (&plain.points, &plain.axes));
    }
    let sweep = Sweep { points: &plan.curve_points, arcs: &[], radius: plan.radius, bore: plan.inner_radius };
    assert_sound(sweep, Overlap::BetweenLegs);
}

/// An indexed poly curve directrix through `points` with `segments`.
fn indexed_fixture(points: &[[f64; 3]], segments: &str, radius: f64) -> String {
    let list: Vec<_> = points.iter().map(|[x, y, z]| format!("({x:?},{y:?},{z:?})")).collect();
    CORNER_FIXTURE
        .replace(
            "#30=IFCPOLYLINE((#27,#28,#29));",
            &format!("#39=IFCCARTESIANPOINTLIST3D(({}));\n#30=IFCINDEXEDPOLYCURVE(#39,({segments}),.F.);", list.join(",")),
        )
        .replace("#30,0.1,$,$,$", &format!("#30,{radius:?},$,$,$"))
}

// A rebar helix authored as arcs joined by lines that double back 4.6 mm
// inside a 4 mm disk: line, arc, then the short reversing line.
fn arc_short_reversal_fixture() -> String {
    let points = [
        [212.13203, 483.13203, 4.5],
        [178.46606, 479.20147, 5.55312],
        [137.45252, 471.21324, 6.88368],
        [98.12608, 457.09793, 8.25556],
        [102.36571, 458.99504, 8.10207],
    ];
    indexed_fixture(&points, "IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,5))", 4.)
}

// Arcs on one circle, each starting again `back` behind the previous
// arc's end and joined to it by a line that reverses its end tangent, as a
// rebar stirrup helix is authored: 4 mm disk, 271 mm circle, 16.3 degree arcs.
fn stirrup_helix_fixture(arcs: usize, back: f64) -> String {
    let (centre, radius, pitch) = ([212.13203, 212.13203], 271., 2.56);
    let (span, back) = (16.3_f64.to_radians(), back / radius);
    let at = |angle: f64, z: f64| [centre[0] + radius * angle.cos(), centre[1] + radius * angle.sin(), z];
    let mut points = vec![at(1.4, 0.)];
    let mut segments = vec![];
    let (mut angle, mut z) = (1.53, 1.);
    for _ in 0..arcs {
        let n = points.len();
        segments.push(format!("IFCLINEINDEX(({n},{}))", n + 1));
        points.push(at(angle, z));
        points.push(at(angle + span / 2., z + pitch / 2.));
        points.push(at(angle + span, z + pitch));
        segments.push(format!("IFCARCINDEX(({},{},{}))", n + 1, n + 2, n + 3));
        angle += span - back;
        z += pitch * (1. - back / span);
    }
    indexed_fixture(&points, &segments.join(","), 4.)
}

