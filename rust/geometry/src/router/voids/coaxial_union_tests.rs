// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for the coaxial footprint-union overlapping-cluster void path.

use super::*;
use crate::bool2d::{compute_signed_area, union_contours_to_shapes};
use crate::csg::ClippingProcessor;
use crate::mesh::Mesh;
use crate::router::GeometryRouter;
use nalgebra::{Point2, Point3, Vector3};

impl GeometryRouter {
    /// Test entry to the owned execution's coaxial prism builder.
    fn build_coaxial_prisms(
        &self,
        result: &Mesh,
        cands: &[UnionCand],
        members: &[usize],
        axis: &Vector3<f64>,
    ) -> Option<(Vec<Mesh>, bool, Vec<usize>, f64)> {
        crate::program::openings::execute::Execution::new(self.tessellation_quality())
            .build_coaxial_prisms(result, cands, members, axis)
    }
}

/// Closed axis-aligned box mesh (per-face vertices, outward normals) spanning
/// `[min, max]`.
fn box_mesh(min: [f64; 3], max: [f64; 3]) -> Mesh {
    let c = |sx: usize, sy: usize, sz: usize| {
        [
            if sx == 0 { min[0] } else { max[0] },
            if sy == 0 { min[1] } else { max[1] },
            if sz == 0 { min[2] } else { max[2] },
        ]
    };
    let corners = [
        c(0, 0, 0),
        c(1, 0, 0),
        c(1, 1, 0),
        c(0, 1, 0),
        c(0, 0, 1),
        c(1, 0, 1),
        c(1, 1, 1),
        c(0, 1, 1),
    ];
    let faces: [[usize; 4]; 6] = [
        [0, 3, 2, 1],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [2, 3, 7, 6],
        [0, 4, 7, 3],
        [1, 2, 6, 5],
    ];
    let mut m = Mesh::new();
    for f in &faces {
        let a = corners[f[0]];
        let b = corners[f[1]];
        let d = corners[f[2]];
        let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let e2 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
        let n = [
            e1[1] * e2[2] - e1[2] * e2[1],
            e1[2] * e2[0] - e1[0] * e2[2],
            e1[0] * e2[1] - e1[1] * e2[0],
        ];
        let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt().max(1e-30);
        let nn = [(n[0] / len) as f32, (n[1] / len) as f32, (n[2] / len) as f32];
        let base = (m.positions.len() / 3) as u32;
        for &i in f {
            m.positions.extend_from_slice(&[
                corners[i][0] as f32,
                corners[i][1] as f32,
                corners[i][2] as f32,
            ]);
            m.normals.extend_from_slice(&nn);
        }
        m.indices
            .extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    m
}

/// A 4 m (X) × 0.3 m (Y, thin) × 3 m (Z) slab-like host, centred at origin.
fn host_wall() -> Mesh {
    box_mesh([-2.0, -0.15, -1.5], [2.0, 0.15, 1.5])
}

/// A `NonRectangular` box opening spanning `[min, max]`, penetration axis +Y.
fn box_opening_y(min: [f64; 3], max: [f64; 3]) -> CutterKind {
    let m = box_mesh(min, max);
    CutterKind::NonRectangular(
        m,
        Point3::new(min[0], min[1], min[2]),
        Point3::new(max[0], max[1], max[2]),
        Some(Vector3::new(0.0, 1.0, 0.0)),
    )
}

fn vol(m: &Mesh) -> f64 {
    super::mesh_signed_volume(m).abs()
}

fn watertight(m: &Mesh) -> bool {
    crate::exact_topology::strict_closed_mesh(m)
}

// ---------------------------------------------------------------------------
// 2D union primitive
// ---------------------------------------------------------------------------

#[test]
fn overlapping_squares_union_to_one_shape() {
    // Two unit squares overlapping by half → one shape, area = union (1.5), not
    // the pairwise sum (2.0).
    let a: Vec<Point2<f64>> = vec![
        Point2::new(0.0, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(1.0, 1.0),
        Point2::new(0.0, 1.0),
    ];
    let b: Vec<Point2<f64>> = vec![
        Point2::new(0.5, 0.0),
        Point2::new(1.5, 0.0),
        Point2::new(1.5, 1.0),
        Point2::new(0.5, 1.0),
    ];
    let shapes = union_contours_to_shapes(&[a, b]);
    assert_eq!(shapes.len(), 1, "overlapping squares merge to one shape");
    assert!(shapes[0].holes.is_empty());
    let area = compute_signed_area(&shapes[0].outer).abs();
    assert!((area - 1.5).abs() < 1e-6, "union area {area}, expected 1.5");
}

#[test]
fn ring_of_bars_unions_to_one_shape_with_a_hole() {
    // Four bars forming a square frame → one outer shape with one hole (mullion).
    let bar = |min: [f64; 2], max: [f64; 2]| -> Vec<Point2<f64>> {
        vec![
            Point2::new(min[0], min[1]),
            Point2::new(max[0], min[1]),
            Point2::new(max[0], max[1]),
            Point2::new(min[0], max[1]),
        ]
    };
    let bars = vec![
        bar([0.0, 0.0], [3.0, 1.0]), // bottom
        bar([0.0, 2.0], [3.0, 3.0]), // top
        bar([0.0, 0.0], [1.0, 3.0]), // left
        bar([2.0, 0.0], [3.0, 3.0]), // right
    ];
    let shapes = union_contours_to_shapes(&bars);
    assert_eq!(shapes.len(), 1, "frame is one connected shape");
    assert_eq!(shapes[0].holes.len(), 1, "the frame leaves one central hole");
}

#[test]
fn far_apart_squares_yield_two_shapes() {
    // Two disjoint squares (a clustered pair that does NOT actually overlap in 2D)
    // → two shapes → two disjoint prisms downstream.
    let a: Vec<Point2<f64>> = vec![
        Point2::new(0.0, 0.0),
        Point2::new(1.0, 0.0),
        Point2::new(1.0, 1.0),
        Point2::new(0.0, 1.0),
    ];
    let b: Vec<Point2<f64>> = vec![
        Point2::new(5.0, 0.0),
        Point2::new(6.0, 0.0),
        Point2::new(6.0, 1.0),
        Point2::new(5.0, 1.0),
    ];
    let shapes = union_contours_to_shapes(&[a, b]);
    assert_eq!(shapes.len(), 2, "disjoint squares stay two shapes");
}

// ---------------------------------------------------------------------------
// footprint + frame helpers
// ---------------------------------------------------------------------------

#[test]
fn ortho_frame_is_orthonormal() {
    for axis in [
        Vector3::new(0.0, 1.0, 0.0),
        Vector3::new(1.0, 0.0, 0.0),
        Vector3::new(0.3, 0.5, -0.8),
    ] {
        let (u, v, d) = super::ortho_frame(&axis).expect("frame");
        assert!((u.norm() - 1.0).abs() < 1e-9);
        assert!((v.norm() - 1.0).abs() < 1e-9);
        assert!((d.norm() - 1.0).abs() < 1e-9);
        assert!(u.dot(&v).abs() < 1e-9);
        assert!(u.dot(&d).abs() < 1e-9);
        assert!(v.dot(&d).abs() < 1e-9);
    }
}

#[test]
fn cutter_footprint_recovers_box_cross_section_and_depth() {
    let m = box_mesh([-1.0, -0.4, -0.6], [0.2, 0.4, 0.6]); // penetrate +Y
    let (u, v, d) = super::ortho_frame(&Vector3::new(0.0, 1.0, 0.0)).unwrap();
    let fp = super::cutter_footprint(&m, &u, &v, &d).expect("box has caps");
    assert!((fp.z_lo - (-0.4)).abs() < 1e-6);
    assert!((fp.z_hi - 0.4).abs() < 1e-6);
    // Union of the footprint contours = the X×Z cross-section = 1.2 × 1.2 = 1.44.
    let shapes = union_contours_to_shapes(&fp.contours);
    assert_eq!(shapes.len(), 1);
    let area = compute_signed_area(&shapes[0].outer).abs();
    assert!((area - 1.44).abs() < 1e-4, "footprint area {area}");
}

// ---------------------------------------------------------------------------
// end-to-end prepass
// ---------------------------------------------------------------------------

/// Run just the prepass on a fresh host + opening set, returning
/// (result, consumed, host_mutated).
fn run_prepass(openings: &[CutterKind]) -> (Mesh, Vec<bool>, bool) {
    super::set_enabled_override(Some(true));
    let router = GeometryRouter::new();
    let clipper = ClippingProcessor::new();
    let mut result = host_wall();
    let refs: Vec<&CutterKind> = openings.iter().collect();
    let mut consumed = vec![false; openings.len()];
    let mut mutated = false;
    router.coaxial_union_prepass(&mut result, &refs, &mut consumed, &mut mutated, &clipper);
    super::set_enabled_override(None);
    (result, consumed, mutated)
}

#[test]
fn two_overlapping_coaxial_boxes_union_into_one_void() {
    // A: X∈[-1.0,0.2], B: X∈[-0.2,1.0]; both Z∈[-0.6,0.6], through +Y.
    let openings = [
        box_opening_y([-1.0, -0.4, -0.6], [0.2, 0.4, 0.6]),
        box_opening_y([-0.2, -0.4, -0.6], [1.0, 0.4, 0.6]),
    ];
    let host_v = vol(&host_wall());
    let (result, consumed, mutated) = run_prepass(&openings);
    assert!(mutated, "prepass must cut the overlapping cluster");
    assert!(consumed.iter().all(|&c| c), "both openings consumed by the union");
    assert!(watertight(&result), "union cut must be watertight");
    // Union footprint X∈[-1.0,1.0] (2.0) × Z∈[-0.6,0.6] (1.2) = 2.4, × 0.3 thick.
    let removed = host_v - vol(&result);
    assert!(
        (removed - 0.72).abs() < 5e-3,
        "removed {removed}, expected union 0.72 (not the pairwise sum 0.864)"
    );
}

#[test]
fn mixed_depth_bands_slice_into_multiple_prisms() {
    // A through-cut (Y∈[-0.4,0.4]) plus a shallower cutter (Y∈[-0.4,0.0]) sharing
    // a face. Depth-slicing splits the axis at 0.0 → 2 slabs → ≥ 2 prisms, and the
    // shallow cutter is NEVER stretched past its authored Y=0.0.
    let router = GeometryRouter::new();
    let a = box_mesh([-0.6, -0.4, -0.6], [0.6, 0.4, 0.6]);
    let b = box_mesh([-0.6, -0.4, -0.6], [0.6, 0.0, 0.6]);
    let mk = |m: Mesh| super::UnionCand {
        idx: 0,
        mesh: m,
        dir: Vector3::new(0.0, 1.0, 0.0),
        lo: [0.0; 3],
        hi: [0.0; 3],
    };
    let cands = vec![mk(a), mk(b)];
    let host = host_wall();
    let (prisms, multi_slab, contributors, max_removed) = router
        .build_coaxial_prisms(&host, &cands, &[0, 1], &Vector3::new(0.0, 1.0, 0.0))
        .expect("depth-slicing handles mixed bands");
    assert!(
        max_removed > 0.0 && max_removed.is_finite(),
        "removed-volume upper bound is a finite positive number ({max_removed})"
    );
    assert!(prisms.len() >= 2, "two depth bands slice into >= 2 prisms");
    assert!(multi_slab, "two depth bands flag multi-slab fusion");
    // Both cutters straddle a slab midpoint (the through-cut both, the shallow one
    // the -Y slab), so both contribute and are eligible for consumption.
    assert_eq!(contributors, vec![0, 1], "both bands contribute to a slab");
}

#[test]
fn partial_depth_cutter_is_not_over_cut_end_to_end() {
    // A: through-cut over X∈[-1.0,0.2]. B: a recess from the -Y face to mid
    // (Y∈[-0.4,0.0]) over X∈[-0.2,1.0], overlapping A. The FULL void pipeline (the
    // coaxial union path, or the exact kernel it defers to on the watertight
    // self-check) must remove the true 2.5D union (0.576 m³), NEVER the naive
    // through-union (0.72) that would wrongly bore B all the way through the slab.
    super::set_enabled_override(Some(true));
    let router = GeometryRouter::new();
    let openings = vec![
        box_opening_y([-1.0, -0.4, -0.6], [0.2, 0.4, 0.6]), // through
        box_opening_y([-0.2, -0.4, -0.6], [1.0, 0.0, 0.6]), // recess to Y=0
    ];
    let ctx = super::super::VoidContext {
        merged_openings: openings.clone(),
        openings,
        param: None,
        bool2d: None,
    };
    let host = host_wall();
    let host_v = vol(&host);
    let cut = router.apply_void_context(host, &ctx, 1);
    super::set_enabled_override(None);
    assert!(watertight(&cut), "partial-depth cut must be watertight");
    let removed = host_v - vol(&cut);
    assert!(
        (removed - 0.576).abs() < 5e-3,
        "removed {removed}, expected true 2.5D union 0.576 (not through-union 0.72)"
    );
}

#[test]
fn sub_ztol_shallow_recess_is_not_dropped_end_to_end() {
    // A WIDE but very SHALLOW recess (authored depth < z_tol) overlapping a
    // through-cut on the same axis. The depth-slicing coalesces the recess's whole
    // depth band away (< z_tol), so it passes the per-slab midpoint filter for NO
    // slab and contributes NOTHING to the union prisms. The OLD code marked every
    // cluster member consumed on a successful subtract, so the recess's material was
    // DROPPED entirely (removed ≈ 0.36, the through-cut alone). The fix consumes only
    // the cutters that fed an emitted slab, leaving the recess for the exact path,
    // which removes it faithfully (removed ≈ 0.4056: through-cut + shallow recess).
    //
    // Host: X[-2,2] × Y[-0.15,0.15] × Z[-1.5,1.5] (thin +Y axis).
    // Through: X[-1,0], Z[-0.6,0.6], authored Y[-1,1]  → 1.0 × 1.2 × 0.3 = 0.36.
    // Recess:  X[-0.2,1.8], Z[-1.2,1.2], authored Y[-0.16,-0.14] (20 mm band, below
    //          the ~21 mm z_tol) → cuts from the -Y face to -0.14 = 10 mm deep over
    //          the footprint NOT already bored by the through-cut:
    //          (4.8 - 0.24) × 0.01 = 0.0456.  Total removed ≈ 0.4056.
    super::set_enabled_override(Some(true));
    let router = GeometryRouter::new();
    let openings = vec![
        box_opening_y([-1.0, -1.0, -0.6], [0.0, 1.0, 0.6]),      // through-cut
        box_opening_y([-0.2, -0.16, -1.2], [1.8, -0.14, 1.2]),  // wide shallow recess
    ];
    let ctx = super::super::VoidContext {
        merged_openings: openings.clone(),
        openings,
        param: None,
        bool2d: None,
    };
    let host = host_wall();
    let host_v = vol(&host);
    let cut = router.apply_void_context(host, &ctx, 1);
    super::set_enabled_override(None);
    assert!(watertight(&cut), "cut must be watertight");
    let removed = host_v - vol(&cut);
    assert!(
        removed > 0.38,
        "removed {removed}: the sub-z_tol shallow recess was DROPPED (old code \
         removed only the ~0.36 through-cut)"
    );
    assert!(
        (removed - 0.4056).abs() < 8e-3,
        "removed {removed}, expected through-cut + shallow recess ≈ 0.4056 \
         (not the through-union / over-cut)"
    );
}

/// Rotate a mesh (positions + normals) about the world Z axis by `deg` degrees.
fn rotate_z(m: &Mesh, deg: f64) -> Mesh {
    let (s, c) = deg.to_radians().sin_cos();
    let mut out = m.clone();
    for p in out.positions.chunks_exact_mut(3) {
        let (x, y) = (p[0] as f64, p[1] as f64);
        p[0] = (x * c - y * s) as f32;
        p[1] = (x * s + y * c) as f32;
    }
    for n in out.normals.chunks_exact_mut(3) {
        let (x, y) = (n[0] as f64, n[1] as f64);
        n[0] = (x * c - y * s) as f32;
        n[1] = (x * s + y * c) as f32;
    }
    out
}

#[test]
fn tilted_member_defers_to_exact_and_does_not_over_cut() {
    // A straight through-cut (axis +Y) overlapped by a DEEP box tilted ~7° about Z.
    // cos(7°) ≈ 0.9925 > 0.985, so the OLD coaxial gate wrongly classified this
    // cluster coaxial and reconstructed the tilted cutter as a prism from caps
    // projected ⟂ the reference axis — a footprint inflated by ~depth·sin(7°) that
    // OVER-CUTS the host. The tightened (1 − 1e-6) gate defers the tilted cluster to
    // the exact 3D union (which unions the ACTUAL solids, no projection), so the
    // feature-ON removed volume matches the feature-OFF exact sequential path exactly
    // — never the over-cut.
    let straight = box_opening_y([-1.0, -0.6, -0.6], [0.2, 0.6, 0.6]);
    let base = box_mesh([-0.2, -0.6, -0.6], [1.0, 0.6, 0.6]);
    let tilted_mesh = rotate_z(&base, 7.0);
    let (tmn, tmx) = tilted_mesh.bounds();
    let (s, c) = 7f64.to_radians().sin_cos();
    let tilted = CutterKind::NonRectangular(
        tilted_mesh,
        Point3::new(tmn.x as f64, tmn.y as f64, tmn.z as f64),
        Point3::new(tmx.x as f64, tmx.y as f64, tmx.z as f64),
        Some(Vector3::new(-s, c, 0.0)), // +Y rotated 7° about Z
    );
    let openings = vec![straight, tilted];
    let ctx = super::super::VoidContext {
        merged_openings: openings.clone(),
        openings,
        param: None,
        bool2d: None,
    };
    let host_v = vol(&host_wall());

    let router = GeometryRouter::new();
    super::set_enabled_override(Some(true));
    let on = router.apply_void_context(host_wall(), &ctx, 1);
    super::set_enabled_override(Some(false));
    let off = router.apply_void_context(host_wall(), &ctx, 1);
    super::set_enabled_override(None);

    assert!(watertight(&on), "feature-on tilted cut must be watertight");
    let removed_on = host_v - vol(&on);
    let removed_off = host_v - vol(&off);
    assert!(
        removed_on > 0.0 && removed_off > 0.0,
        "both paths cut something (on {removed_on}, off {removed_off})"
    );
    assert!(
        (removed_on - removed_off).abs() < 5e-3,
        "tilted cluster: feature-on removed {removed_on} must match the exact \
         feature-off {removed_off} (the OLD 0.985 prism path OVER-CUT)"
    );
}

#[test]
fn non_coaxial_cluster_routes_through_union3d() {
    // Two overlapping boxes with PERPENDICULAR penetration axes (+Y and +X). Not
    // coaxial → the 3D union_many fallback cuts them; both consumed, watertight.
    let a = box_opening_y([-0.6, -0.4, -0.6], [0.6, 0.4, 0.6]); // dir +Y
    let m = box_mesh([-1.6, -0.15, -0.4], [-0.4, 0.15, 0.4]);
    let b = CutterKind::NonRectangular(
        m,
        Point3::new(-1.6, -0.15, -0.4),
        Point3::new(-0.4, 0.15, 0.4),
        Some(Vector3::new(1.0, 0.0, 0.0)), // dir +X (perpendicular)
    );
    let (result, consumed, mutated) = run_prepass(&[a, b]);
    assert!(mutated, "non-coaxial overlap still cut via union_many");
    assert!(consumed.iter().all(|&c| c), "both consumed by the 3D union");
    assert!(watertight(&result), "union3d cut must be watertight");
}

#[test]
fn touching_but_padded_disjoint_boxes_stay_unclustered() {
    // A 3 mm gap: after the 1 mm pad each side (2 mm), the padded AABBs are still
    // 1 mm apart → separate components → the prepass leaves BOTH for the disjoint
    // batching / sequential path (no consumption, no mutation).
    let openings = [
        box_opening_y([-1.0, -0.4, -0.6], [-0.2, 0.4, 0.6]),
        box_opening_y([-0.197, -0.4, -0.6], [0.6, 0.4, 0.6]), // 3 mm gap
    ];
    let host_v = vol(&host_wall());
    let (result, consumed, mutated) = run_prepass(&openings);
    assert!(!mutated, "padded-disjoint boxes must not be clustered/cut here");
    assert!(consumed.iter().all(|&c| !c), "nothing consumed by the prepass");
    assert!((vol(&result) - host_v).abs() < 1e-9, "host untouched");
}

#[test]
fn feature_off_is_a_noop_and_deterministic() {
    // With the override OFF the prepass early-returns: host untouched, nothing
    // consumed — identical to the pre-#129 behaviour (the sequential path then
    // cuts these openings). Byte-identical across repeated runs.
    let openings = [
        box_opening_y([-1.0, -0.4, -0.6], [0.2, 0.4, 0.6]),
        box_opening_y([-0.2, -0.4, -0.6], [1.0, 0.4, 0.6]),
    ];
    let router = GeometryRouter::new();
    let clipper = ClippingProcessor::new();
    let run = || -> (Vec<f32>, Vec<u32>, Vec<f32>, Vec<bool>, bool) {
        super::set_enabled_override(Some(false));
        let mut result = host_wall();
        let refs: Vec<&CutterKind> = openings.iter().collect();
        let mut consumed = vec![false; openings.len()];
        let mut mutated = false;
        router.coaxial_union_prepass(&mut result, &refs, &mut consumed, &mut mutated, &clipper);
        super::set_enabled_override(None);
        (
            result.positions.clone(),
            result.indices.clone(),
            result.normals.clone(),
            consumed,
            mutated,
        )
    };
    let host = host_wall();
    let (p1, i1, n1, c1, m1) = run();
    let (p2, i2, n2, _, _) = run();
    assert!(!m1, "feature-off prepass does not mutate");
    assert!(c1.iter().all(|&c| !c), "feature-off consumes nothing");
    assert_eq!(p1, host.positions, "feature-off leaves the host byte-identical");
    assert_eq!(i1, host.indices);
    assert_eq!(n1, host.normals, "feature-off leaves normals byte-identical");
    assert_eq!((p1, i1, n1), (p2, i2, n2), "deterministic across runs");
}

/// Offset `d` from a site 9 km out (native positions are absolute).
fn far(d: [f64; 3]) -> [f64; 3] {
    const F: [f64; 3] = [9000.375, 5000.25, 300.125];
    [F[0] + d[0], F[1] + d[1], F[2] + d[2]]
}

/// One mesh holding every part's triangles, indices rebased.
fn joined(parts: &[&Mesh]) -> Mesh {
    let mut mesh = Mesh::new();
    for part in parts {
        let offset = (mesh.positions.len() / 3) as u32;
        mesh.positions.extend_from_slice(&part.positions);
        mesh.indices.extend(part.indices.iter().map(|i| offset + i));
    }
    mesh
}

/// A single unpaired triangle: the crack that leaves a host open.
fn crack_triangle(corners: [[f64; 3]; 3]) -> Mesh {
    let mut mesh = Mesh::new();
    for p in corners {
        mesh.positions.extend(p.map(|x| x as f32));
    }
    mesh.indices = vec![0, 1, 2];
    mesh
}

/// `accept_cut`'s removed volume over an OPEN host 9 km out (native positions
/// are absolute). One unpaired triangle inside the wall stands in for a crack
/// (normal -X); the cut removes a 1 m rod from the wall's -X face, moving the
/// mesh's bounding-box centre by 0.5 m. `vol_before` and the after reading
/// must share one reference point, or the untouched crack leaves
/// `(o_after - o_before)·N/6` (-0.17 m³ here) in the removed volume and a
/// bound tighter than the rod still accepts the cut (#4632).
#[test]
fn accept_cut_reads_before_and_after_about_one_point_on_an_open_far_host_4632() {
    let rod = box_mesh(far([-1.0, 0.0, 0.0]), far([0.0, 0.125, 0.125]));
    let wall = box_mesh(far([0.0, 0.0, 0.0]), far([3.0, 1.0, 3.0]));
    let crack = crack_triangle([far([1.5, 0.0, 0.5]), far([1.5, 0.0, 2.5]), far([1.5, 1.0, 0.5])]);
    let host = joined(&[&rod, &wall, &crack]);
    let cut = joined(&[&wall, &crack]);
    let rod_volume = 1.0 * 0.125 * 0.125;

    let run = |max_removed: f64| {
        let mut result = host.clone();
        accept_cut(&mut result, cut.clone(), max_removed)
    };
    assert!(run(rod_volume * (1.0 + 1e-6)), "a bound just above the rod's volume admits the cut");
    assert!(!run(rod_volume * (1.0 - 1e-3)), "a bound just below the rod's volume refuses it");
}

#[test]
fn issue_6940_distinct_recess_depths_preserve_the_intervening_pier() {
    // ISSUE_126 #73349: a long through cutter makes 1%-span coalescing
    // swallow the two ends of a shallow opposite-face recess. Selecting it
    // by the enlarged slab's midpoint fills the authored 50 mm solid pier.
    let host = box_mesh([26.077, 0.0, 0.0], [26.307, 2.0, 2.143]);
    let bounds = [
        ([11.007, 0.4, 1.629], [26.387, 1.6, 2.143]),
        ([24.027, 0.4, 1.543], [26.167, 1.6, 1.629]),
        ([26.217, 0.4, 1.543], [26.307, 1.6, 1.629]),
    ];
    let cands: Vec<_> = bounds.into_iter().enumerate().map(|(idx, (lo, hi))| UnionCand {
        idx, mesh: box_mesh(lo, hi), dir: Vector3::x(), lo, hi,
    }).collect();
    let router = GeometryRouter::new();
    let (prisms, _, _, _) = router.build_coaxial_prisms(
        &host, &cands, &[0, 1, 2], &Vector3::x(),
    ).expect("bounded coaxial source prisms");
    let inside = |mesh: &Mesh, x, z| super::super::geom::point_inside_mesh_agreed(
        mesh, Point3::new(x, 1.0, z),
    );
    assert!(prisms.iter().all(|mesh| inside(mesh, 26.19, 1.58) == Some(false)),
        "a recess must not grow across the intervening solid pier");
    for (x, z) in [(26.12, 1.58), (26.25, 1.58), (26.19, 1.8)] {
        assert!(prisms.iter().any(|mesh| inside(mesh, x, z) == Some(true)),
            "the authored recesses and through cut must remain represented");
    }
}

#[test]
fn issue_6940_same_kernel_cell_depths_do_not_make_degenerate_slabs() {
    // Real dental #167/#207: transforms leave two copies of one authored
    // boundary 15 nm apart. The exact kernel cannot represent the sliver.
    let host = box_mesh([0.0, 0.0, 0.0], [1.0, 1.0, 0.5]);
    let cands: Vec<_> = [0.11299999803304672, 0.11300001293420792]
        .into_iter().enumerate().map(|(idx, z)| {
            let lo = [0.2, 0.2, z];
            let hi = [0.8, 0.8, 0.3799999952316284];
            UnionCand { idx, mesh: box_mesh(lo, hi), dir: Vector3::z(), lo, hi }
        }).collect();
    let (prisms, multi_slab, contributors, _) = GeometryRouter::new()
        .build_coaxial_prisms(&host, &cands, &[0, 1], &Vector3::z())
        .expect("same-cell source boundaries must yield a representable cutter");
    assert!(!multi_slab, "numerical copies must not add an internal interface");
    assert_eq!(contributors, vec![0, 1], "both authored cutters remain consumed");
    assert_eq!(prisms.len(), 1, "identical footprints form one connected cutter");
    assert!(mesh_is_closed_exact(&prisms[0]));
    assert_eq!(super::super::geom::point_inside_mesh_agreed(
        &prisms[0], Point3::new(0.5, 0.5, 0.2)), Some(true));
}

#[path = "rvt01_6305_tests.rs"]
mod rvt01_6305;

fn depth_boundary_candidates(limits: [f64; 2], axis: usize, upper_face: bool) -> Vec<UnionCand> {
    limits.into_iter().enumerate().map(|(idx, limit)| {
        let (mut lo, mut hi) = ([0.125; 3], [0.375; 3]);
        lo[axis] = if upper_face { -0.5 } else { limit };
        hi[axis] = if upper_face { limit } else { 0.5 };
        // Overlapping, distinct footprints: neither opening may be discarded.
        lo[(axis + 1) % 3] += idx as f64 * 0.125;
        hi[(axis + 1) % 3] += idx as f64 * 0.125;
        let mut dir = Vector3::zeros();
        dir[axis] = 1.0;
        UnionCand { idx, mesh: box_mesh(lo, hi), dir, lo, hi }
    }).collect()
}

#[test]
fn issue_7640_subgrid_depths_across_cell_boundary_defer_without_consuming_cutters() {
    // Review r4310799293: adjacent f32 values on opposite sides of a kernel
    // half-cell boundary must not introduce a nanometre-thick internal slab.
    let grid = crate::kernel::mesh_bridge::SNAP_GRID;
    let host = box_mesh([-1.0; 3], [1.0; 3]);
    for sign in [-1.0, 1.0] {
        let boundary = (sign * 7406.5 * grid) as f32;
        let limits = [boundary.next_down() as f64, boundary.next_up() as f64];
        assert!((limits[1] - limits[0]) > NORMALIZE_EPSILON);
        assert!((limits[1] - limits[0]) < grid);
        assert_ne!((limits[0] / grid).round(), (limits[1] / grid).round());
        for axis in 0..3 {
            for upper_face in [false, true] {
                let cands = depth_boundary_candidates(limits, axis, upper_face);
                for members in [[0, 1], [1, 0]] {
                    assert!(GeometryRouter::new().build_coaxial_prisms(
                        &host, &cands, &members, &cands[0].dir,
                    ).is_none(), "defer the whole cluster, sign={sign}, axis={axis}, upper={upper_face}");
                }
            }
        }
    }
}

#[test]
fn issue_7640_one_grid_step_authored_depths_remain_separate() {
    let grid = crate::kernel::mesh_bridge::SNAP_GRID;
    let limits = [7406.0 * grid, 7407.0 * grid];
    let host = box_mesh([-1.0; 3], [1.0; 3]);
    for axis in 0..3 {
        let cands = depth_boundary_candidates(limits, axis, false);
        let (prisms, multi_slab, contributors, _) = GeometryRouter::new()
            .build_coaxial_prisms(&host, &cands, &[0, 1], &cands[0].dir)
            .expect("one full kernel step remains a distinct authored band");
        assert!(multi_slab);
        assert_eq!(contributors, vec![0, 1]);
        assert_eq!(prisms.len(), 2);
        assert!(prisms.iter().all(mesh_is_closed_exact));
        let bands: Vec<_> = prisms.iter().map(|p| {
            let (lo, hi) = p.bounds();
            (lo[axis] as f64, hi[axis] as f64)
        }).collect();
        assert_eq!(bands, vec![(limits[0], limits[1]), (limits[1], 0.5)],
            "the small authored band must neither grow nor disappear");
    }
}

#[test]
fn issue_6940_depth_slice_seams_do_not_become_host_jambs() {
    // A 12 mm render layer in front of a 250 mm core. The through opening
    // crosses the interface; another opening contributes an 11 mm depth.
    let render = box_mesh([0.0, 0.0, 0.0], [1.0, 0.012, 1.0]);
    let core = box_mesh([0.0, 0.012, 0.0], [1.0, 0.262, 1.0]);
    let host = joined(&[&render, &core]);
    let bounds = [
        ([0.2, 0.0, 0.2], [0.8, 0.274, 0.8]),
        ([0.6, 0.0, 0.6], [0.9, 0.011, 0.9]),
    ];
    let cands: Vec<_> = bounds.into_iter().enumerate().map(|(idx, (lo, hi))| UnionCand {
        idx, mesh: box_mesh(lo, hi), dir: Vector3::y(), lo, hi,
    }).collect();
    let (prisms, _, _, _) = GeometryRouter::new().build_coaxial_prisms(
        &host, &cands, &[0, 1], &Vector3::y(),
    ).expect("coaxial cutters have recoverable footprints");
    for y in [0.0105, 0.0115, 0.0125] {
        assert!(prisms.iter().any(|p| super::super::geom::point_inside_mesh_agreed(
            p, Point3::new(0.4, y, 0.4),
        ) == Some(true)), "through cutter lost its interior at depth {y}");
    }
    assert!(prisms.iter().all(|p| super::super::geom::point_inside_mesh_agreed(
        p, Point3::new(0.85, 0.02, 0.85),
    ) == Some(false)), "the shallow cutter must keep its authored depth");
}

// ---------------------------------------------------------------------------
// abutting footprints (the kernel merges the prisms, #8156)
// ---------------------------------------------------------------------------

/// Triangles whose three vertices lie within `tol` of the plane `x = at`.
fn triangles_on_plane_x(m: &Mesh, at: f64, tol: f64) -> usize {
    m.indices
        .chunks_exact(3)
        .filter(|t| {
            t.iter().all(|&i| {
                let x = m.positions[i as usize * 3] as f64 + m.origin[0];
                (x - at).abs() < tol
            })
        })
        .count()
}

/// Two openings that abut in the file reach the 2D union a few micrometres
/// apart, so it hands the kernel two prisms that land one snap cell apart. The
/// kernel merges them; no sliver of host stands on the seam.
#[test]
fn abutting_boxes_a_snap_cell_apart_cut_as_one_void() {
    const GAP: f64 = 8e-6;
    let openings = [
        box_opening_y([-1.0, -0.4, -0.6], [0.2, 0.4, 0.6]),
        box_opening_y([0.2 + GAP, -0.4, -0.6], [1.0, 0.4, 0.6]),
    ];
    let host_v = vol(&host_wall());
    let (result, consumed, mutated) = run_prepass(&openings);
    assert!(mutated, "prepass must cut the abutting cluster");
    assert!(consumed.iter().all(|&c| c), "both openings consumed by the union");
    assert!(watertight(&result), "union cut must be watertight");
    let removed = host_v - vol(&result);
    assert!((removed - 0.72).abs() < 5e-3, "removed {removed}, expected 0.72");
    // The tolerance must exceed a snap cell (1.53e-5): the sheet this test
    // guards against sits at the kernel grid's 0.1999969 / 0.2000122, which a
    // 1e-6 probe walks straight past.
    assert_eq!(
        triangles_on_plane_x(&result, 0.2, 3e-5) + triangles_on_plane_x(&result, 0.2 + GAP, 3e-5),
        0,
        "triangles left on the seam plane"
    );
}

/// A 160 um pier is ten snap cells wide: both of its faces stand.
#[test]
fn a_pier_wider_than_a_snap_cell_between_boxes_is_kept() {
    const PIER: f64 = 160e-6;
    let openings = [
        box_opening_y([-1.0, -0.4, -0.6], [0.2, 0.4, 0.6]),
        box_opening_y([0.2 + PIER, -0.4, -0.6], [1.0, 0.4, 0.6]),
    ];
    let (result, consumed, mutated) = run_prepass(&openings);
    assert!(mutated, "prepass must cut the cluster");
    assert!(consumed.iter().all(|&c| c), "both openings consumed by the union");
    assert!(watertight(&result), "union cut must be watertight");
    // The kernel grid puts the pier faces at 0.199997 and 0.200165, so the
    // tolerance has to be wider than a snap cell but under half the pier.
    assert!(
        triangles_on_plane_x(&result, 0.2, 3e-5) > 0
            && triangles_on_plane_x(&result, 0.2 + PIER, 3e-5) > 0,
        "both pier faces must remain"
    );
}

/// Two overlapping through-openings, run through the pass after `spend`
/// escalations of one boolean. Returns the consumed marks and the escalations
/// of the boolean last begun, which a new boolean resets.
fn prepass_after(spend: u64) -> (Vec<bool>, u64) {
    let (consumed, count, _) = prepass_recording(spend, 0.2);
    (consumed, count)
}

/// As above, the second opening ending at depth `back`, plus the failures the
/// pass left on record.
fn prepass_recording(spend: u64, back: f64) -> (Vec<bool>, u64, usize) {
    let first = box_opening_y([-0.6, -0.2, -0.5], [0.1, 0.2, 0.5]);
    let second = box_opening_y([-0.1, -0.2, -0.3], [0.6, back, 0.7]);
    let clipper = ClippingProcessor::new();
    let (mut host, mut consumed, mut mutated) = (host_wall(), vec![false; 2], false);
    let execution = Execution::new(GeometryRouter::new().tessellation_quality());
    budget::begin();
    (0..spend).for_each(|_| budget::note_escalation());
    super::set_enabled_override(Some(true));
    execution.coaxial_union_prepass(
        &mut host, &[&first, &second], &mut consumed, &mut mutated, &clipper,
    );
    super::set_enabled_override(None);
    (consumed, budget::count(), clipper.failure_count())
}

#[test]
fn issue_14136_no_union_starts_once_the_element_budget_is_spent() {
    let profile = budget::TestProfile::new();
    profile.set_cap(Some(1_000));
    profile.set_element_cap(Some(100));
    let _element = budget::enter_element();
    assert_eq!(prepass_after(100), (vec![false; 2], 100), "no boolean began");
}

#[test]
fn issue_14136_one_tripped_boolean_does_not_end_the_union_pass() {
    let profile = budget::TestProfile::new();
    profile.set_cap(Some(1_000));
    profile.set_element_cap(Some(100_000));
    let _element = budget::enter_element();
    let (consumed, _) = prepass_after(1_000);
    assert_eq!(consumed, vec![true; 2], "the element still had budget");
}

/// `n` through openings in a row, 1.5 mm apart so they cluster but never merge,
/// every other one recessed so that the cluster needs two depth slabs.
fn row_of_openings(n: usize) -> Vec<UnionCand> {
    (0..n)
        .map(|i| {
            let x = i as f64 * 0.0515;
            let back = if i % 2 == 0 { 0.3 } else { 0.1 };
            let mesh = box_mesh([x, -0.2, 0.5], [x + 0.05, back, 0.55]);
            let (lo, hi) = ([x, -0.2, 0.5], [x + 0.05, back, 0.55]);
            UnionCand { idx: i, mesh, dir: Vector3::y(), lo, hi }
        })
        .collect()
}

#[test]
fn issue_14136_a_cluster_too_large_to_align_is_left_to_the_exact_path() {
    let host = box_mesh([-1.0, 0.0, 0.0], [12.0, 0.2, 1.0]);
    let router = GeometryRouter::new();
    let prisms = |n: usize| {
        let members: Vec<usize> = (0..n).collect();
        router.build_coaxial_prisms(&host, &row_of_openings(n), &members, &Vector3::y())
    };
    let (kept, multi_slab, ..) = prisms(8).expect("a small cluster is still fused");
    assert!(multi_slab && kept.len() == 12, "8 front and 4 back prisms, got {}", kept.len());
    assert!(prisms(160).is_none(), "240 prisms are not built for a fuse");

    // The 3D union starts no boolean at all for such a cluster.
    let (cands, members) = (row_of_openings(160), (0..160).collect::<Vec<_>>());
    let (mut result, before) = (host.clone(), budget::op_sequence());
    assert!(!union3d::subtract(&mut result, &cands, &members, &ClippingProcessor::new()));
    assert_eq!(budget::op_sequence(), before);
}

/// The pass with a recessed second opening, so the prisms must be fused, and
/// `left` escalations of the element budget still to spend.
fn recessed_prepass_with(left: u64) -> (Vec<bool>, u64, usize) {
    let profile = budget::TestProfile::new();
    profile.set_cap(Some(1_000_000));
    profile.set_element_cap(Some(100_000));
    let _element = budget::enter_element();
    prepass_recording(100_000 - left, 0.05)
}

#[test]
fn issue_14136_no_3d_union_starts_once_the_prisms_spent_the_element_budget() {
    let (consumed, last_boolean, _) = recessed_prepass_with(50);
    assert_eq!(consumed, vec![false; 2], "the prisms trip the element");
    assert!(last_boolean > 0, "no boolean began after the one that tripped");
}

#[test]
fn issue_14136_a_refused_cluster_leaves_no_failure_on_record() {
    let (consumed, _, failures) = recessed_prepass_with(200);
    assert_eq!((consumed, failures), (vec![false; 2], 0), "the exact cuts report instead");
}
