// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for the analytic convex-prism (oriented-box) subtraction path.

use super::*;
use crate::router::GeometryRouter;
use crate::{Mesh, Point3, Vector3};

/// Closed box mesh with outward flat-shaded faces (per-face vertices), built
/// from an oriented frame: `center + axes·(±half)`.
pub(super) fn framed_box_mesh(center: [f64; 3], axes: [[f64; 3]; 3], half: [f64; 3]) -> Mesh {
    let corner = |sx: f64, sy: f64, sz: f64| -> [f64; 3] {
        let mut p = center;
        for k in 0..3 {
            p[k] += axes[0][k] * (sx * half[0])
                + axes[1][k] * (sy * half[1])
                + axes[2][k] * (sz * half[2]);
        }
        p
    };
    let c = [
        corner(-1.0, -1.0, -1.0),
        corner(1.0, -1.0, -1.0),
        corner(1.0, 1.0, -1.0),
        corner(-1.0, 1.0, -1.0),
        corner(-1.0, -1.0, 1.0),
        corner(1.0, -1.0, 1.0),
        corner(1.0, 1.0, 1.0),
        corner(-1.0, 1.0, 1.0),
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
        let a = c[f[0]];
        let b = c[f[1]];
        let d = c[f[2]];
        let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let e2 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
        let n = [
            e1[1] * e2[2] - e1[2] * e2[1],
            e1[2] * e2[0] - e1[0] * e2[2],
            e1[0] * e2[1] - e1[1] * e2[0],
        ];
        let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt().max(1e-30);
        let nn = [
            (n[0] / len) as f32,
            (n[1] / len) as f32,
            (n[2] / len) as f32,
        ];
        let base = (m.positions.len() / 3) as u32;
        for &i in f {
            m.positions.extend_from_slice(&[
                c[i][0] as f32,
                c[i][1] as f32,
                c[i][2] as f32,
            ]);
            m.normals.extend_from_slice(&nn);
        }
        m.indices
            .extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    m
}

pub(super) fn axis_frame() -> [[f64; 3]; 3] {
    [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
}

/// Frame rotated by `angle` radians about Z.
pub(super) fn rot_z_frame(angle: f64) -> [[f64; 3]; 3] {
    let (s, c) = angle.sin_cos();
    [[c, s, 0.0], [-s, c, 0.0], [0.0, 0.0, 1.0]]
}

/// A 4 m × 0.3 m × 3 m wall (thin along Y), centred at `center`, in frame `axes`.
fn wall(center: [f64; 3], axes: [[f64; 3]; 3]) -> Mesh {
    framed_box_mesh(center, axes, [2.0, 0.15, 1.5])
}

pub(super) fn ctx_of(openings: Vec<CutterKind>) -> VoidContext {
    VoidContext {
        merged_openings: openings.clone(),
        openings,
        param: None,
        bool2d: None,
    }
}

pub(super) fn mesh_volume(m: &Mesh) -> f64 {
    super::super::geom::mesh_signed_volume(m).abs()
}

pub(super) fn watertight(m: &Mesh) -> bool {
    crate::exact_topology::strict_closed_mesh(m)
}

/// An L-shaped (non-convex) cutter: two glued boxes sharing a face, welded to
/// one closed shell via the exact union of their triangles is complex; instead
/// author it directly as an open-stepped shell that is NOT a box (extra
/// interior planes). The detection must reject it.
fn l_shaped_cutter() -> Mesh {
    // Two boxes side by side with different heights — the merged mesh has two
    // top planes on the same axis, which `detect_box` must reject even though
    // each individual facet is axis-aligned.
    let a = framed_box_mesh([0.0, 0.0, 0.5], axis_frame(), [0.4, 0.4, 0.5]);
    let b = framed_box_mesh([0.6, 0.0, 0.25], axis_frame(), [0.2, 0.4, 0.25]);
    let mut m = a;
    let base = (m.positions.len() / 3) as u32;
    m.positions.extend_from_slice(&b.positions);
    m.normals.extend_from_slice(&b.normals);
    m.indices.extend(b.indices.iter().map(|i| i + base));
    m
}

#[test]
fn box_cutter_through_wall_watertight_and_volume_exact() {
    let router = GeometryRouter::new();
    let host = wall([0.0, 0.0, 0.0], axis_frame());
    // Window 1.0 × 1.0, penetrating the full 0.3 thickness plus slack.
    let cutter = framed_box_mesh([0.3, 0.0, 0.2], axis_frame(), [0.5, 0.4, 0.5]);
    let (mn, mx) = cutter.bounds();
    let ctx = ctx_of(vec![CutterKind::NonRectangular(
        cutter,
        Point3::new(mn.x as f64, mn.y as f64, mn.z as f64),
        Point3::new(mx.x as f64, mx.y as f64, mx.z as f64),
        Some(Vector3::new(0.0, 1.0, 0.0)),
    )]);
    let (cut, residual) = router
        .try_prism_cut(&host, &ctx)
        .expect("box cutter must take the prism path");
    assert!(residual.is_none(), "single eligible opening leaves no residual");
    assert!(watertight(&cut), "prism cut must be watertight");
    // Removed volume = 1.0 × 0.3 × 1.0 (the cutter clamped to the wall).
    let removed = mesh_volume(&host) - mesh_volume(&cut);
    assert!(
        (removed - 0.3).abs() < 1.0e-3,
        "removed {removed}, expected 0.3"
    );
}

#[test]
fn rotated_prism_cutter_fires_and_reconciles() {
    let router = GeometryRouter::new();
    let frame = rot_z_frame(0.5); // ~28.6° in plan — far past the axis-aligned gates
    let host = wall([10.0, 5.0, 2.0], frame);
    // Window box in the SAME rotated frame, poking through the thickness.
    let cutter = framed_box_mesh(
        {
            // center + 0.3·len_axis + 0.2·up_axis
            let mut c = [10.0, 5.0, 2.0];
            for k in 0..3 {
                c[k] += frame[0][k] * 0.3 + frame[2][k] * 0.2;
            }
            c
        },
        frame,
        [0.5, 0.4, 0.5],
    );
    let (mn, mx) = cutter.bounds();
    let ctx = ctx_of(vec![CutterKind::NonRectangular(
        cutter,
        Point3::new(mn.x as f64, mn.y as f64, mn.z as f64),
        Point3::new(mx.x as f64, mx.y as f64, mx.z as f64),
        None,
    )]);
    let (cut, residual) = router
        .try_prism_cut(&host, &ctx)
        .expect("rotated box cutter must take the prism path");
    assert_eq!(
        dedup_cut_vertices(&cut, &host).positions,
        cut.positions,
        "the returned prism mesh must already contain the weld that the caller emits"
    );
    assert!(residual.is_none());
    assert!(watertight(&cut), "rotated prism cut must be watertight");
    let removed = mesh_volume(&host) - mesh_volume(&cut);
    assert!(
        (removed - 0.3).abs() < 1.0e-3,
        "removed {removed}, expected 0.3"
    );
}

#[test]
fn non_convex_cutter_falls_back() {
    let router = GeometryRouter::new();
    let host = wall([0.0, 0.0, 0.0], axis_frame());
    let cutter = l_shaped_cutter();
    let (mn, mx) = cutter.bounds();
    let ctx = ctx_of(vec![CutterKind::NonRectangular(
        cutter,
        Point3::new(mn.x as f64, mn.y as f64, mn.z as f64),
        Point3::new(mx.x as f64, mx.y as f64, mx.z as f64),
        None,
    )]);
    assert!(
        router.try_prism_cut(&host, &ctx).is_none(),
        "non-box cutter must defer to the exact kernel"
    );
}

#[test]
fn open_shell_cutter_falls_back() {
    let router = GeometryRouter::new();
    let host = wall([0.0, 0.0, 0.0], axis_frame());
    // A box with one face deleted: not a closed 2-manifold.
    let mut cutter = framed_box_mesh([0.3, 0.0, 0.2], axis_frame(), [0.5, 0.4, 0.5]);
    cutter.indices.truncate(cutter.indices.len() - 6);
    let (mn, mx) = cutter.bounds();
    let ctx = ctx_of(vec![CutterKind::NonRectangular(
        cutter,
        Point3::new(mn.x as f64, mn.y as f64, mn.z as f64),
        Point3::new(mx.x as f64, mx.y as f64, mx.z as f64),
        None,
    )]);
    assert!(
        router.try_prism_cut(&host, &ctx).is_none(),
        "open-shell cutter must defer (volume/manifold reconciliation)"
    );
}

#[test]
fn multi_window_host_watertight_and_volume_exact() {
    let router = GeometryRouter::new();
    let host = wall([0.0, 0.0, 0.0], axis_frame());
    let mut openings = Vec::new();
    for i in 0..3 {
        let cx = -1.3 + i as f64 * 1.2;
        let cutter = framed_box_mesh([cx, 0.0, 0.1], axis_frame(), [0.35, 0.4, 0.45]);
        let (mn, mx) = cutter.bounds();
        openings.push(CutterKind::NonRectangular(
            cutter,
            Point3::new(mn.x as f64, mn.y as f64, mn.z as f64),
            Point3::new(mx.x as f64, mx.y as f64, mx.z as f64),
            Some(Vector3::new(0.0, 1.0, 0.0)),
        ));
    }
    let ctx = ctx_of(openings);
    // NOTE: path coverage is asserted through the RETURN VALUE, never through
    // `take_prism_stats()` — the stats are process-global atomics shared by
    // every concurrently running test in this binary, so exact counts are a
    // scheduling race (CI x86_64 runners interleave differently than a local
    // many-core arm64). `Some(..)` proves the prism path fired; a `None`
    // residual proves EVERY opening was cut analytically.
    let (cut, residual) = router
        .try_prism_cut(&host, &ctx)
        .expect("three windows must all take the prism path");
    assert!(residual.is_none(), "all three windows must be analytic");
    assert!(watertight(&cut), "multi-window cut must be watertight");
    let removed = mesh_volume(&host) - mesh_volume(&cut);
    let expect = 3.0 * 0.7 * 0.3 * 0.9;
    assert!(
        (removed - expect).abs() < 1.0e-3,
        "removed {removed}, expected {expect}"
    );
}

#[test]
fn mixed_eligible_and_ineligible_returns_residual() {
    let router = GeometryRouter::new();
    let host = wall([0.0, 0.0, 0.0], axis_frame());
    let window = framed_box_mesh([-1.0, 0.0, 0.2], axis_frame(), [0.4, 0.4, 0.4]);
    let (wmn, wmx) = window.bounds();
    let l = l_shaped_cutter();
    let (lmn, lmx) = l.bounds();
    let ctx = ctx_of(vec![
        CutterKind::NonRectangular(
            window,
            Point3::new(wmn.x as f64, wmn.y as f64, wmn.z as f64),
            Point3::new(wmx.x as f64, wmx.y as f64, wmx.z as f64),
            Some(Vector3::new(0.0, 1.0, 0.0)),
        ),
        CutterKind::NonRectangular(
            l,
            Point3::new(lmn.x as f64, lmn.y as f64, lmn.z as f64),
            Point3::new(lmx.x as f64, lmx.y as f64, lmx.z as f64),
            None,
        ),
    ]);
    let (cut, residual) = router
        .try_prism_cut(&host, &ctx)
        .expect("the eligible window must be cut analytically");
    let residual = residual.expect("the L-shaped void must come back as residual");
    assert_eq!(residual.merged_openings.len(), 1);
    assert!(watertight(&cut));
    // Only the window was removed so far.
    let removed = mesh_volume(&host) - mesh_volume(&cut);
    let expect = 0.8 * 0.3 * 0.8;
    assert!(
        (removed - expect).abs() < 1.0e-3,
        "removed {removed}, expected {expect}"
    );
}

#[test]
fn blind_recess_keeps_authored_depth() {
    let router = GeometryRouter::new();
    let host = wall([0.0, 0.0, 0.0], axis_frame());
    // Recess: half the wall thickness deep, entering from the -Y face only
    // (front face at y = -0.15; recess bottom at y = 0.0, strictly interior).
    let cutter = framed_box_mesh([0.0, -0.1, 0.0], axis_frame(), [0.4, 0.1, 0.4]);
    let (mn, mx) = cutter.bounds();
    let ctx = ctx_of(vec![CutterKind::NonRectangular(
        cutter,
        Point3::new(mn.x as f64, mn.y as f64, mn.z as f64),
        Point3::new(mx.x as f64, mx.y as f64, mx.z as f64),
        Some(Vector3::new(0.0, 1.0, 0.0)),
    )]);
    let (cut, residual) = router
        .try_prism_cut(&host, &ctx)
        .expect("blind recess must take the prism path");
    assert!(residual.is_none());
    assert!(watertight(&cut), "recess cut must be watertight");
    // Removed = recess ∩ wall = 0.8 × 0.15 × 0.8 (from front face to bottom).
    let removed = mesh_volume(&host) - mesh_volume(&cut);
    let expect = 0.8 * 0.15 * 0.8;
    assert!(
        (removed - expect).abs() < 1.0e-3,
        "removed {removed}, expected {expect}"
    );
}

#[test]
fn deterministic_output() {
    let router = GeometryRouter::new();
    let host = wall([100.0, 50.0, 20.0], rot_z_frame(0.3));
    let frame = rot_z_frame(0.3);
    let cutter = framed_box_mesh(
        {
            let mut c = [100.0, 50.0, 20.0];
            for k in 0..3 {
                c[k] += frame[0][k] * 0.4;
            }
            c
        },
        frame,
        [0.5, 0.4, 0.5],
    );
    let (mn, mx) = cutter.bounds();
    let mk = |cutter: Mesh| {
        ctx_of(vec![CutterKind::NonRectangular(
            cutter,
            Point3::new(mn.x as f64, mn.y as f64, mn.z as f64),
            Point3::new(mx.x as f64, mx.y as f64, mx.z as f64),
            None,
        )])
    };
    let (a, _) = router.try_prism_cut(&host, &mk(cutter.clone())).unwrap();
    let (b, _) = router.try_prism_cut(&host, &mk(cutter)).unwrap();
    assert_eq!(a.positions, b.positions, "prism cut must be deterministic");
    assert_eq!(a.indices, b.indices);
    assert_eq!(a.normals, b.normals);
}

#[test]
fn engulfing_cutter_defers_to_exact_semantics() {
    let router = GeometryRouter::new();
    let host = wall([0.0, 0.0, 0.0], axis_frame());
    // A box that contains the whole wall: the exact path owns the
    // engulf/redundant-void semantics (#964), so the prism path must defer.
    let cutter = framed_box_mesh([0.0, 0.0, 0.0], axis_frame(), [3.0, 1.0, 2.0]);
    let (mn, mx) = cutter.bounds();
    let ctx = ctx_of(vec![CutterKind::NonRectangular(
        cutter,
        Point3::new(mn.x as f64, mn.y as f64, mn.z as f64),
        Point3::new(mx.x as f64, mx.y as f64, mx.z as f64),
        None,
    )]);
    assert!(router.try_prism_cut(&host, &ctx).is_none());
}

/// Closed stepped-extrusion cutter (the ISSUE_098 rebated masonry opening):
/// outer profile rectangle over the first depth slab, smaller inner rectangle
/// over the second, with the exposed step ring capped by four trapezoids — a
/// watertight stepped solid. Depth axis +Y; profiles in (x, z).
fn stepped_cutter(
    outer: ([f64; 2], [f64; 2]),
    inner: ([f64; 2], [f64; 2]),
    y0: f64,
    y_step: f64,
    y1: f64,
) -> Mesh {
    let mut m = Mesh::new();
    // Quad with the winding auto-oriented so its normal points along `want`.
    let mut quad = |mut corners: [[f64; 3]; 4], want: [f64; 3]| {
        let n_of = |c: &[[f64; 3]; 4]| {
            let e1 = [c[1][0] - c[0][0], c[1][1] - c[0][1], c[1][2] - c[0][2]];
            let e2 = [c[3][0] - c[0][0], c[3][1] - c[0][1], c[3][2] - c[0][2]];
            [
                e1[1] * e2[2] - e1[2] * e2[1],
                e1[2] * e2[0] - e1[0] * e2[2],
                e1[0] * e2[1] - e1[1] * e2[0],
            ]
        };
        let n = n_of(&corners);
        if n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0.0 {
            corners.swap(1, 3);
        }
        let n = n_of(&corners);
        let l = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt().max(1e-30);
        let nf = [(n[0] / l) as f32, (n[1] / l) as f32, (n[2] / l) as f32];
        let base = (m.positions.len() / 3) as u32;
        for p in corners {
            m.positions
                .extend_from_slice(&[p[0] as f32, p[1] as f32, p[2] as f32]);
            m.normals.extend_from_slice(&nf);
        }
        m.indices
            .extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    };
    let (o_lo, o_hi) = outer;
    let (i_lo, i_hi) = inner;
    let o = [
        [o_lo[0], o_lo[1]],
        [o_hi[0], o_lo[1]],
        [o_hi[0], o_hi[1]],
        [o_lo[0], o_hi[1]],
    ];
    let iv = [
        [i_lo[0], i_lo[1]],
        [i_hi[0], i_lo[1]],
        [i_hi[0], i_hi[1]],
        [i_lo[0], i_hi[1]],
    ];
    let at = |p: [f64; 2], y: f64| [p[0], y, p[1]];
    // Bottom cap at y0 (outer profile, normal -Y) and top cap at y1 (inner,
    // +Y).
    quad([at(o[0], y0), at(o[1], y0), at(o[2], y0), at(o[3], y0)], [0.0, -1.0, 0.0]);
    quad([at(iv[0], y1), at(iv[1], y1), at(iv[2], y1), at(iv[3], y1)], [0.0, 1.0, 0.0]);
    // Step ring at y_step: four trapezoids (outer edge k, inner edge k) — no
    // T-junctions against the side walls.
    for k in 0..4 {
        let k1 = (k + 1) % 4;
        quad(
            [
                at(o[k], y_step),
                at(o[k1], y_step),
                at(iv[k1], y_step),
                at(iv[k], y_step),
            ],
            [0.0, 1.0, 0.0],
        );
    }
    // Side walls: outer ring over [y0, y_step], inner over [y_step, y1]; the
    // outward direction is the edge's 2D normal.
    let mut walls = |ring: [[f64; 2]; 4], ya: f64, yb: f64| {
        for k in 0..4 {
            let k1 = (k + 1) % 4;
            let e = [ring[k1][0] - ring[k][0], ring[k1][1] - ring[k][1]];
            let want = [e[1], 0.0, -e[0]]; // outward for a CCW (x,z) ring
            quad(
                [
                    at(ring[k], ya),
                    at(ring[k1], ya),
                    at(ring[k1], yb),
                    at(ring[k], yb),
                ],
                want,
            );
        }
    };
    walls(o, y0, y_step);
    walls(iv, y_step, y1);
    m
}

#[test]
fn rebated_stepped_cutter_fires_watertight_and_volume_exact() {
    // 4 m × 0.3 m × 3 m wall centred at origin (thin along Y).
    let router = GeometryRouter::new();
    let host = wall([0.0, 0.0, 0.0], axis_frame());
    // Rebated window: outer 1.2×1.2 over the front 0.15 m + slack, inner
    // 0.9×0.9 over the back 0.15 m + slack (the masonry Anschlag).
    let cutter = stepped_cutter(
        ([-0.6, -0.6], [0.6, 0.6]),
        ([-0.45, -0.45], [0.45, 0.45]),
        -0.25,
        0.0,
        0.25,
    );
    let (mn, mx) = cutter.bounds();
    let ctx = ctx_of(vec![CutterKind::NonRectangular(
        cutter,
        Point3::new(mn.x as f64, mn.y as f64, mn.z as f64),
        Point3::new(mx.x as f64, mx.y as f64, mx.z as f64),
        Some(Vector3::new(0.0, 1.0, 0.0)),
    )]);
    let _ = take_prism_defers();
    let got = router.try_prism_cut(&host, &ctx);
    if got.is_none() {
        panic!(
            "rebated stepped cutter must take the prism path; defers={:?}",
            take_prism_defers()
        );
    }
    // `Some(..)` + `None` residual prove the analytic path cut the (single)
    // opening; see the multi-window test for why global stats counters must
    // not be asserted from parallel unit tests.
    let (cut, residual) = got.unwrap();
    assert!(residual.is_none(), "the rebated opening must be analytic");
    assert!(
        watertight(&cut),
        "stepped cut must be watertight (quantized 2-manifold)"
    );
    // Removed = outer 1.2² over the front half (0.15) + inner 0.9² over the
    // back half (0.15).
    let removed = mesh_volume(&host) - mesh_volume(&cut);
    let expect = 1.2 * 1.2 * 0.15 + 0.9 * 0.9 * 0.15;
    assert!(
        (removed - expect).abs() < 2.0e-3,
        "removed {removed}, expected {expect}"
    );
}

/// Build a mesh from explicit f64 triangles (per-triangle vertices, computed
/// flat normal). Used to author precise boundary-edge configurations for the
/// `closed_or_hairline` self-check.
fn mesh_from_tris(tris: &[[[f64; 3]; 3]]) -> Mesh {
    let mut m = Mesh::new();
    for t in tris {
        let e1 = [
            t[1][0] - t[0][0],
            t[1][1] - t[0][1],
            t[1][2] - t[0][2],
        ];
        let e2 = [
            t[2][0] - t[0][0],
            t[2][1] - t[0][1],
            t[2][2] - t[0][2],
        ];
        let n = [
            e1[1] * e2[2] - e1[2] * e2[1],
            e1[2] * e2[0] - e1[0] * e2[2],
            e1[0] * e2[1] - e1[1] * e2[0],
        ];
        let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt().max(1e-30);
        let nn = [
            (n[0] / len) as f32,
            (n[1] / len) as f32,
            (n[2] / len) as f32,
        ];
        let base = (m.positions.len() / 3) as u32;
        for v in t {
            m.positions
                .extend_from_slice(&[v[0] as f32, v[1] as f32, v[2] as f32]);
            m.normals.extend_from_slice(&nn);
        }
        m.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    m
}

/// The ORIGINAL midpoint-only hairline predicate (pre-fix), reproduced verbatim
/// so the tightening can be demonstrated against the exact configuration it
/// wrongly accepted. Do not "improve" this — it is a frozen witness.
fn old_closed_or_hairline(mesh: &Mesh) -> bool {
    type K = (i64, i64, i64);
    let key = |i: u32| -> K {
        let b = i as usize * 3;
        let q = |v: f32| (v as f64 / 1.0e-4).round() as i64;
        (
            q(mesh.positions[b]),
            q(mesh.positions[b + 1]),
            q(mesh.positions[b + 2]),
        )
    };
    let mut edges: std::collections::HashMap<(K, K), i64> = std::collections::HashMap::new();
    for tri in mesh.indices.chunks_exact(3) {
        let (ka, kb, kc) = (key(tri[0]), key(tri[1]), key(tri[2]));
        if ka == kb || kb == kc || kc == ka {
            continue;
        }
        for (x, y) in [(ka, kb), (kb, kc), (kc, ka)] {
            *edges.entry((x, y)).or_insert(0) += 1;
            *edges.entry((y, x)).or_insert(0) -= 1;
        }
    }
    if edges.is_empty() {
        return false;
    }
    let mut bad: Vec<(K, K, i64)> = Vec::new();
    for (&(a, b), &c) in edges.iter() {
        if c > 0 {
            bad.push((a, b, c));
        }
    }
    if bad.is_empty() {
        return true;
    }
    if bad.len() > 64 {
        return false;
    }
    let p = |k: K| [k.0 as f64, k.1 as f64, k.2 as f64];
    let dist_pt_seg = |x: [f64; 3], a: [f64; 3], b: [f64; 3]| -> f64 {
        let ab = sub(b, a);
        let l2 = dot(ab, ab);
        if l2 <= 0.0 {
            return norm(sub(x, a));
        }
        let t = (dot(sub(x, a), ab) / l2).clamp(0.0, 1.0);
        norm(sub(x, add(a, scale(ab, t))))
    };
    for (i, &(a, b, _)) in bad.iter().enumerate() {
        let mid = scale(add(p(a), p(b)), 0.5);
        let dir_i = sub(p(b), p(a));
        let mut covered = false;
        for (j, &(c, d, _)) in bad.iter().enumerate() {
            if i == j {
                continue;
            }
            if dot(dir_i, sub(p(d), p(c))) >= 0.0 {
                continue;
            }
            if dist_pt_seg(mid, p(c), p(d)) <= 2.0 {
                covered = true;
                break;
            }
        }
        if !covered {
            return false;
        }
    }
    true
}

/// A LONG unmatched boundary edge (`A→B`, 10 m along +x on the grid line y=0)
/// whose midpoint is merely GRAZED by a reverse-oriented edge that runs 0.3 mm
/// (3 grid units) off that line. The old midpoint-only test declared `A→B`
/// "covered" — the reverse edge passes 0.15 mm from the midpoint — and admitted
/// this open triangle as watertight, the exact hole the whole prism safety net
/// leans on. The tightened test groups edges by their supporting LINE: the
/// reverse edge is NOT collinear with `A→B` (its far endpoint sits 3 grid units
/// off, beyond the 2-unit slack), so `A→B` is genuinely uncovered along its own
/// line and the surface is correctly rejected.
#[test]
fn hairline_long_edge_grazed_by_offline_reverse_now_rejected() {
    // Single open triangle: base A→B on y=0, apex 3 grid units off the line.
    let m = mesh_from_tris(&[[[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 0.000_3, 0.0]]]);
    assert!(
        old_closed_or_hairline(&m),
        "the OLD midpoint test wrongly accepted the grazed long edge"
    );
    assert!(
        !closed_or_hairline(&m),
        "the tightened test must reject the genuinely-open long edge"
    );
}

/// Regression guard for the tightening: a genuine near-collinear hairline —
/// where the reverse edge DOES lie along the boundary line (0.1 mm / 1 grid
/// unit off, inside the 2-unit slack) and fully covers it — must still be
/// accepted, so the stricter self-check does not needlessly defer real
/// hairline hosts to the exact path.
#[test]
fn hairline_true_collinear_cover_still_accepted() {
    let m = mesh_from_tris(&[[[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 0.000_1, 0.0]]]);
    assert!(
        closed_or_hairline(&m),
        "a near-collinear fully-covered hairline must remain accepted"
    );
}

/// The census's undirected ±1 edge balance (#3435), reimplemented here on
/// purpose rather than imported: the real one, `edge_stats` in
/// `rust/geometry/tests/triangulation_invariance.rs`, lives in the
/// integration-test binary of this crate, which a `src` unit-test module
/// cannot depend on (it is a separate compilation target, built after the
/// library). This mirrors only the `open` field of that struct — count an
/// undirected edge (grid-quantized like `closed_or_hairline`'s own key, so
/// the two predicates read the identical triangle soup) as open when its
/// forward and reverse use counts differ — and is intentionally a second copy
/// of the same one-line rule `edge_stats` already states; that duplication is
/// exactly the shape #3435 is about, not an accident of this test.
fn undirected_open_edge_count(mesh: &Mesh) -> usize {
    type K = (i64, i64, i64);
    let key = |i: u32| -> K {
        let b = i as usize * 3;
        let q = |v: f32| (v as f64 / 1.0e-4).round() as i64;
        (
            q(mesh.positions[b]),
            q(mesh.positions[b + 1]),
            q(mesh.positions[b + 2]),
        )
    };
    let mut uses: std::collections::HashMap<(K, K), (u32, u32)> = std::collections::HashMap::new();
    for tri in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (key(tri[0]), key(tri[1]), key(tri[2]));
        if a == b || b == c || c == a {
            continue;
        }
        for (x, y) in [(a, b), (b, c), (c, a)] {
            let e = uses.entry((x.min(y), x.max(y))).or_insert((0, 0));
            if x < y {
                e.0 += 1;
            } else {
                e.1 += 1;
            }
        }
    }
    uses.values().filter(|&&(f, r)| f != r).count()
}

/// #3435: `closed_or_hairline` and the census's undirected ±1 balance are two
/// different definitions of "closed", and this mesh is the minimal witness
/// that they DISAGREE.
///
/// Three triangles, sharing points `A=(0,0,0)`, `B=(10,0,0)`, `M=(5,0,0)`
/// (collinear) and an off-line apex `C`:
///   - `(A, B, C)` — one face using the FULL boundary edge `A→B`.
///   - `(M, A, C)` and `(B, M, C)` — an adjacent face using the SAME boundary,
///     but split at `M` and wound the other way, i.e. `M→A` then `B→M`.
///
/// Every edge touching `C` cancels exactly (each is walked once each
/// direction across the three triangles), so the only uncancelled directed
/// edges are `A→B`, `M→A`, `B→M` — a T-junction: one face's full-length edge,
/// covered by the adjacent face's two sub-edges split at an interior point.
/// This is the exact signature #3435 measured on host `#628727` in
/// `ISSUE_068_ARK_NUS_skolebygg.ifc` (a 336 mm pier with two openings): a
/// full-height edge collinearly covered by two sub-edges split off-centre,
/// read `open=3` by the census while `try_prism_cut`'s own gate passed it.
///
/// `closed_or_hairline` ACCEPTS this by design (own module doc: uncancelled
/// directed edges that net to zero everywhere along their shared line). The
/// undirected ±1 balance calls all three of `{A,B}`, `{M,A}`, `{B,M}` open,
/// because each pair is used only once total and has no reverse partner to
/// balance against — it has no collinear-coverage step, so it cannot see that
/// the "reverse" is split across two edges rather than missing.
///
/// This test does not say which reading is right — #3435 tracks that
/// decision — it pins that they currently disagree, so a change to either
/// definition has to touch this assertion on purpose.
#[test]
fn t_junction_hairline_accepted_but_undirected_balance_reports_open() {
    let a = [0.0, 0.0, 0.0];
    let b = [10.0, 0.0, 0.0];
    let m = [5.0, 0.0, 0.0];
    let c = [0.0, 1.0, 1.0];
    let mesh = mesh_from_tris(&[[a, b, c], [m, a, c], [b, m, c]]);

    assert!(
        closed_or_hairline(&mesh),
        "closed_or_hairline must accept the T-junction (its own hairline contract)"
    );
    assert_ne!(
        undirected_open_edge_count(&mesh),
        0,
        "the undirected ±1 balance must call the same mesh open (no collinear-coverage step)"
    );
}

/// Minimal single-slab unit-square `PrismFrame`, for exercising
/// `try_merge_prisms` directly without routing through a full mesh.
fn square_frame(d: V3, u: V3, v: V3, d0: f64, d1: f64) -> PrismFrame {
    let profile = vec![[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
    PrismFrame {
        u,
        v,
        d,
        planes: vec![d0, d1],
        profiles: vec![profile],
        slab_area: vec![1.0],
        slab_interior: vec![[0.0, 0.0]],
        bb: ([-0.5, -0.5], [0.5, 0.5]),
    }
}

/// `try_merge_prisms`'s depth-concatenation gate welds at `8 * SNAP_GRID`
/// (~122 µm plane jitter, NOT the geometric `tol`), per the doc comment on
/// `weld`. Pin both sides of the `<=`: a gap exactly at the weld must still
/// merge, and a hair beyond it must not.
#[test]
fn try_merge_prisms_weld_boundary_is_inclusive() {
    const WELD: f64 = 8.0 * crate::kernel::mesh_bridge::SNAP_GRID;
    let a = square_frame([0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], 0.0, 1.0);

    // Exactly at the weld: must merge (Some).
    let b_at = square_frame(
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        1.0 + WELD,
        2.0,
    );
    assert!(
        try_merge_prisms(&a, &b_at, 1.0e-9).is_some(),
        "a gap exactly at the weld threshold must still merge"
    );

    // A hair beyond the weld: must NOT merge (None).
    let b_over = square_frame(
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        1.0 + WELD + 1.0e-9,
        2.0,
    );
    assert!(
        try_merge_prisms(&a, &b_over, 1.0e-9).is_none(),
        "a gap a hair beyond the weld threshold must not merge"
    );
}

/// `try_merge_prisms` requires `dot(a.*, b.*) >= BASIS_TOL` (`1 - 1e-8`) on
/// all three basis vectors before stitching two prisms together. Pin the
/// boundary directly on the dot-product VALUE (no trig round-trip, so the
/// "at threshold" case is bit-exact): a `u`-axis misalignment landing
/// exactly on BASIS_TOL must still merge; a hair past it must not.
#[test]
fn try_merge_prisms_basis_boundary_is_inclusive() {
    const BASIS_TOL: f64 = 1.0 - 1.0e-8;
    let a = square_frame([0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], 0.0, 1.0);

    // dot(a.u, b.u) == BASIS_TOL exactly (a.u == [1,0,0] selects b.u[0]
    // verbatim, so this is bit-exact, not an approximation).
    let b_at = square_frame(
        [0.0, 0.0, 1.0],
        [BASIS_TOL, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        1.0,
        2.0,
    );
    assert!(
        try_merge_prisms(&a, &b_at, 1.0e-9).is_some(),
        "a u-axis misalignment landing exactly on BASIS_TOL must still merge"
    );

    // A hair past it: dot(a.u, b.u) == BASIS_TOL - 1e-9, must reject.
    let b_over = square_frame(
        [0.0, 0.0, 1.0],
        [BASIS_TOL - 1.0e-9, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        1.0,
        2.0,
    );
    assert!(
        try_merge_prisms(&a, &b_over, 1.0e-9).is_none(),
        "a u-axis misalignment a hair past BASIS_TOL must not merge"
    );
}

/// Two boxes of one slightly turned wall read their basis off their own facets
/// (#14569). Merged, both must be written in the basis that is kept: 100 m from
/// the origin a turn of 1e-5 is a millimetre. The depth axis may differ too, by
/// the noise of the stored normals, and either stack may be the lower one.
#[test]
fn try_merge_prisms_writes_both_stacks_in_the_basis_it_keeps() {
    let far = |frame: &mut PrismFrame| {
        for q in frame.profiles[0].iter_mut().chain(&mut frame.slab_interior) {
            q[0] += 100.0;
        }
    };
    let (s, c) = 1.0e-5f64.sin_cos();
    for tilt in [0.0, 1.0e-7f64] {
        // `b` turned about the depth, then tilted about its own v axis.
        let (ts, tc) = tilt.sin_cos();
        let (u, v) = ([c * tc, s * tc, -ts], [-s, c, 0.0]);
        let d = cross(u, v);
        for (from, to) in [(1.0, 2.0), (-1.0, 0.0)] {
            let mut a = square_frame([0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], 0.0, 1.0);
            far(&mut a);
            // Its planes meet those of `a` where the two stacks are, 100 m out.
            let mut b = square_frame(d, u, v, from + 100.0 * ts, to + 100.0 * ts);
            far(&mut b);

            // Both ways round, the first basis is kept.
            for (first, second) in [(&a, &b), (&b, &a)] {
                let merged = try_merge_prisms(first, second, 1.0e-9).expect("the stacks merge");
                assert_eq!(merged.profiles.len(), 2, "the profiles differ by the turn");
                assert_eq!((merged.u, merged.v, merged.d), (first.u, first.v, first.d));
                let (upper, lower) = if from > 0.0 { (&b, &a) } else { (&a, &b) };
                for (k, stack) in [lower, upper].into_iter().enumerate() {
                    // The outer end: the planes at the interface are fused.
                    let outer = |pf: &PrismFrame| if k == 0 { pf.d0() } else { pf.d1() };
                    for (q, p) in merged.profiles[k].iter().zip(&stack.profiles[0]) {
                        let kept = merged.lift(q[0], q[1], outer(&merged));
                        let moved = norm(sub(kept, stack.lift(p[0], p[1], outer(stack))));
                        // A plane tilted by 1e-7 leaves 0.1 µm over the metre
                        // of the square. Taken over as it is, it moves 10 µm.
                        assert!(moved < 2.0e-7, "tilt {tilt}, stack {k} moved by {moved} m");
                    }
                }
            }
        }
    }
}

/// `PrismFrame::contains` is documented as a "Strict interior test (open
/// solid)": points exactly on the depth boundaries `d0`/`d1` must be
/// classified as OUTSIDE, not inside. Every call site in this file only ever
/// probes triangle/piece centroids, which are essentially never bit-exact on
/// a slab plane, so this boundary is otherwise never exercised. Pin it
/// directly against a hand-built axis-aligned frame.
#[test]
fn prism_frame_contains_excludes_depth_boundary_points() {
    let pf = PrismFrame {
        u: [1.0, 0.0, 0.0],
        v: [0.0, 1.0, 0.0],
        d: [0.0, 0.0, 1.0],
        planes: vec![0.0, 10.0],
        profiles: vec![vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]]],
        slab_area: vec![100.0],
        slab_interior: vec![[5.0, 5.0]],
        bb: ([0.0, 0.0], [10.0, 10.0]),
    };

    // Strictly interior in all three axes: inside.
    assert!(pf.contains([5.0, 5.0, 5.0]));

    // Exactly on the d0 plane: must be OUTSIDE (open solid), not inside.
    assert!(
        !pf.contains([5.0, 5.0, 0.0]),
        "a point exactly on the d0 boundary must be excluded by the strict interior test"
    );
    // Exactly on the d1 plane: must be OUTSIDE (open solid), not inside.
    assert!(
        !pf.contains([5.0, 5.0, 10.0]),
        "a point exactly on the d1 boundary must be excluded by the strict interior test"
    );

    // Just outside on either side: outside.
    assert!(!pf.contains([5.0, 5.0, -0.001]));
    assert!(!pf.contains([5.0, 5.0, 10.001]));
}

/// `rings_equal` is documented as "Cyclic CCW-ring equality WITHIN `tol`" —
/// an inclusive bound. A per-coordinate difference of exactly `tol` must
/// still count as equal; only strictly-greater differences must reject the
/// match. `try_merge_prisms`'s only caller of this function (the wall-leaf
/// half-void merge) never happens to land a fixture exactly on this
/// boundary, so pin the `>` vs `>=` distinction directly.
#[test]
fn rings_equal_treats_exact_tolerance_as_equal() {
    let tol = 0.25;
    let a = vec![[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 4.0]];
    let mut b = a.clone();
    // First vertex shifted by exactly `tol` in x: still within tolerance.
    b[0] = [0.25, 0.0];
    assert!(
        rings_equal(&a, &b, tol),
        "a difference exactly at tol must count as equal (inclusive boundary)"
    );

    // Shifted by one ULP past tol: must now be unequal.
    b[0] = [0.25 + 1.0e-9, 0.0];
    assert!(
        !rings_equal(&a, &b, tol),
        "a difference just past tol must be rejected"
    );
}

/// `basis_from_depth` is documented to use "the same seed convention as
/// `OpeningFrame::from_depth`" — both pick seed `+Z` when `|d.z| < 0.9`, else
/// `+Y`. `prepare_prism` builds its frame via `OpeningFrame`/the void-context
/// path while `detect_prism` (mesh-driven) calls `basis_from_depth` directly;
/// if the two thresholds ever drift apart, a depth vector with `|d.z|` in the
/// gap gets a DIFFERENT (u, v) basis from each path, silently corrupting any
/// coordinate exchanged between them (e.g. `try_merge_prisms`'s BASIS_TOL
/// check, which assumes a shared convention). Every existing fixture's depth
/// vectors are axis-aligned or steeply diagonal, so `|d.z|` never actually
/// lands in the band between the two candidate thresholds — pin the
/// cross-function agreement directly for a depth vector that does.
#[test]
fn basis_from_depth_matches_opening_frame_seed_convention() {
    // |z| ~= 0.640, inside (0.09, 0.9): distinguishes a drifted threshold
    // without landing exactly on either candidate boundary.
    let d3 = crate::Vector3::new(0.6, 0.0, 0.5).normalize();
    let d: V3 = [d3.x, d3.y, d3.z];

    let want = super::super::OpeningFrame::from_depth(d3).expect("normalizable depth");
    let (u, v) = basis_from_depth(d).expect("normalizable depth");

    let close = |a: V3, b: [f64; 3]| (0..3).all(|k| (a[k] - b[k]).abs() < 1.0e-12);
    assert!(
        close([want.cross_a.x, want.cross_a.y, want.cross_a.z], u),
        "basis_from_depth's u must match OpeningFrame::from_depth's cross_a for the same seed convention"
    );
    assert!(
        close([want.cross_b.x, want.cross_b.y, want.cross_b.z], v),
        "basis_from_depth's v must match OpeningFrame::from_depth's cross_b for the same seed convention"
    );
}

// --- `dedup_cut_vertices` tolerance boundary (vertex_dedup.rs) ---
//
// These call `dedup_cut_vertices` directly, bypassing the full analytic-prism
// pipeline, so they pin the ULP-scale tolerance itself rather than whatever
// incidental scatter a corpus fixture happens to produce.

/// Bare mesh used for host-only magnitude/pinning inputs. Cut fixtures must
/// carry indices because `dedup_cut_vertices` intentionally ignores orphaned
/// cut vertices after hygiene removes their triangles (#4754).
fn points_mesh(points: &[[f32; 3]]) -> Mesh {
    let mut m = Mesh::new();
    for p in points {
        m.positions.extend_from_slice(p);
    }
    m
}

fn referenced_triangle(points: [[f32; 3]; 3]) -> Mesh {
    let mut mesh = points_mesh(&points);
    mesh.indices.extend_from_slice(&[0, 1, 2]);
    mesh
}

/// `dental_clinic #217` reconstructed directly: the analytic cut emitted the
/// same mid-height seam point through two arithmetic paths, landing at
/// `x = -20.289999008` and `x = -20.290000916` — exactly 2^-19 apart, per the
/// function's own doc comment. `dedup_cut_vertices` must weld them to one
/// vertex so the two half-faces share their seam instead of leaving an
/// unmatched half-edge pair (the hairline-crack defect #217 was filed for).
#[test]
fn dental_clinic_217_seam_vertices_2_pow_neg19_apart_merge() {
    let host = points_mesh(&[[-20.29, 5.0, 0.0]]); // sets the coordinate-magnitude scale only
    let cut = referenced_triangle([
        [-20.289_999_008, 0.0, 0.0],
        [-20.290_000_916, 0.0, 0.0],
        [-20.29, 1.0, 0.0],
    ]);
    let sep = (cut.positions[0] - cut.positions[3]).abs() as f64;
    assert!(
        (sep - 2f64.powi(-19)).abs() < 1e-12,
        "fixture drifted off the documented 2^-19 separation: {sep}"
    );

    let out = dedup_cut_vertices(&cut, &host);
    assert_eq!(
        out.positions[0], out.positions[3],
        "seam vertices 2^-19 apart at x~=20.29 must weld to one point"
    );
}

/// The tolerance's other edge, which protects real geometry: two vertices
/// separated by just OVER the 4-f32-ulp tolerance at the same coordinate
/// magnitude must stay distinct. The function's own doc warns that a coarser
/// general weld (1e-4 m) "collapsed real geometry and took corpus defects
/// from 76 to 90" — this is the boundary that regression guards against.
#[test]
fn vertices_just_past_4ulp_tolerance_do_not_merge() {
    let mag = 20.29_f32;
    let host = points_mesh(&[[mag, 5.0, 0.0]]); // sets the same magnitude scale, far enough not to pin
    let tol = (mag as f64) * (4.0 / 8_388_608.0); // mirrors dedup_cut_vertices' own formula
    let sep = tol * 1.2; // comfortably past the boundary, not just past float noise
    let cut = referenced_triangle([
        [mag, 0.0, 0.0],
        [(mag as f64 + sep) as f32, 0.0, 0.0],
        [mag, 1.0, 0.0],
    ]);
    let actual_sep = (cut.positions[3] - cut.positions[0]).abs() as f64;
    assert!(
        actual_sep > tol,
        "fixture must land past tol={tol}, got sep={actual_sep}"
    );

    let out = dedup_cut_vertices(&cut, &host);
    assert_ne!(
        out.positions[0], out.positions[3],
        "vertices separated past the 4-ulp tolerance must NOT merge (this is the \
         76->90 corpus-defect regression the tight tolerance guards against)"
    );
}

/// A discarded cut vertex can be arbitrarily far from the surviving mesh.
/// It must not enlarge the magnitude-derived tolerance enough to collapse
/// distinct referenced geometry (#4754).
#[test]
fn unreferenced_far_cut_vertex_cannot_inflate_weld_tolerance_4754() {
    let mut cut = points_mesh(&[
        [100_000_000.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [1.001, 0.0, 0.0],
        [1.0, 1.0, 0.0],
    ]);
    cut.indices.extend_from_slice(&[1, 2, 3]);

    let out = dedup_cut_vertices(&cut, &Mesh::new());
    assert_ne!(
        out.positions[3], out.positions[6],
        "an unreferenced distant vertex must not inflate tolerance and merge surviving vertices"
    );
}

// --- `directed_closed` (`mesh_check`) ---
//
// Unlike `dedup_cut_vertices`, this predicate has no hand-tuned numeric
// boundary of its own — it is a fixed 0.1mm-grid edge-cancellation audit with
// no corpus-derived constant to pin. A minimal closed/open mesh exercises the
// real implementation directly and cheaply, so it is covered here rather than
// skipped; it does not need the full cut pipeline to be meaningful.

/// Minimal closed manifold: a tetrahedron, consistently outward-wound. Every
/// directed edge is cancelled by its reverse on the opposite face, so the
/// audit must accept it.
fn tetrahedron_mesh() -> Mesh {
    let tris: [[[f64; 3]; 3]; 4] = [
        [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
        [[0.0, 0.0, 0.0], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]],
        [[0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        [[1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, 1.0, 0.0]],
    ];
    mesh_from_tris(&tris)
}

#[test]
fn closed_tetrahedron_passes_directed_closed() {
    assert!(directed_closed(&tetrahedron_mesh()));
}

/// Drop one face from the same tetrahedron: three of its edges lose their
/// cancelling reverse, leaving a boundary loop. `directed_closed` must reject
/// this — the exact failure mode (unmatched half-edges) the whole
/// `dedup_cut_vertices` module exists to prevent upstream of.
#[test]
fn tetrahedron_missing_face_fails_directed_closed() {
    let mut m = tetrahedron_mesh();
    m.indices.truncate(m.indices.len() - 3); // drop the last triangle
    assert!(!directed_closed(&m));
}

// #4627: exercise the complete analytic route and its final closure audit
// before residual exact openings are applied.
fn box_opening(mesh: Mesh) -> CutterKind {
    let (lo, hi) = mesh.bounds();
    CutterKind::NonRectangular(
        mesh,
        lo.cast(),
        hi.cast(),
        Some(Vector3::new(0.0, 1.0, 0.0)),
    )
}

#[test]
fn issue_4627_closed_partial_cut_agrees_at_origin_and_ten_km() {
    use crate::world_frame_fixture::{placed_box_mesh, WORLD_FRAME_CASES};
    let router = GeometryRouter::new();
    for case in WORLD_FRAME_CASES {
        let host = placed_box_mesh(case, [0.0; 3], [1.0; 3]);
        let cutter = placed_box_mesh(case, [-0.01; 3], [0.75, 1.01, 1.01]);
        let ctx = ctx_of(vec![box_opening(cutter)]);
        let (valid, residual) = router
            .try_prism_cut(&host, &ctx)
            .expect("partial closed box cut");
        assert!(residual.is_none());
        assert!((mesh_volume(&valid) - 0.25).abs() < 1e-6);
        assert!(watertight(&valid));
    }
}

#[test]
fn issue_4627_small_host_with_ten_km_cutter_remains_closed() {
    let router = GeometryRouter::new();
    let host = framed_box_mesh([0.5; 3], axis_frame(), [0.5; 3]);
    for depth in [1.2, 10_000.0] {
        let cutter = framed_box_mesh([0.5; 3], axis_frame(), [0.125, depth * 0.5, 0.125]);
        let ctx = ctx_of(vec![box_opening(cutter)]);
        let (cut, residual) = router
            .try_prism_cut(&host, &ctx)
            .expect("closed through opening");
        assert!(residual.is_none());
        assert!(watertight(&cut));
        assert!((mesh_volume(&cut) - 0.9375).abs() < 1e-6);
    }
}

/// #7633: cleaning newly emitted cut fragments must not delete an untouched
/// authored face. These closed tetrahedra have a 12 µm-high bottom triangle:
/// ordinary cleanup drops it, although it bounds real material. Repeating the
/// component exceeds the bounded hairline matcher, as in the #4754 finalizer
/// control, so partial cleanup cannot masquerade as a closed analytic result.
#[test]
fn issue_7633_prism_cut_preserves_untouched_thin_authored_components() {
    let router = GeometryRouter::new();
    let mut host = wall([0.0; 3], axis_frame());
    let mut components = Vec::new();
    for component in 0..22 {
        let x = 10.0 + component as f64 * 2.0;
        let (a, b, c, d, apex) = (
            [x, 0.000_049, 0.0],
            [x + 1.0, 0.000_049, 0.0],
            [x, 1.0, 0.0],
            [x + 0.5, 0.000_061, 0.0],
            [x, 0.0, 1.0],
        );
        let faces = [[a, b, d], [a, d, c], [d, b, c], [a, apex, b],
            [a, c, apex], [b, apex, c]];
        let tris: Vec<_> = faces.into_iter().map(|mut p| {
            p.swap(1, 2); // Orient each separate solid outward.
            let normal = normalize(cross(sub(p[1], p[0]), sub(p[2], p[0]))).unwrap();
            PTri { p, n: [normal; 3] }
        }).collect();
        let source = mesh_from_ptris(&tris, &Mesh::new());
        assert!(crate::exact_topology::strict_closed_mesh(&source));
        let mut cleaned = source.clone();
        cleaned.clean_degenerate();
        assert!(!crate::exact_topology::strict_closed_mesh(&cleaned),
            "premise: this authored thin face is essential to closure");
        host.merge(&source);
        components.push((x, mesh_volume(&source)));
    }
    let cutter = framed_box_mesh([0.3, 0.0, 0.2], axis_frame(), [0.5, 0.4, 0.5]);
    let ctx = ctx_of(vec![box_opening(cutter)]);
    let (cut, residual) = router.try_prism_cut(&host, &ctx)
        .expect("a genuine window cut must preserve the separate authored solids");
    assert!(residual.is_none());
    assert!(crate::exact_topology::strict_closed_mesh(&cut),
        "the cut and every untouched component must remain closed");
    assert!((mesh_volume(&host) - mesh_volume(&cut) - 0.3).abs() < 1e-4,
        "only the 1 m² window through the 0.3 m wall removes material");
    let result = ptris_from_mesh(&cut).expect("valid analytic result");
    for (x, expected_volume) in components {
        let faces: Vec<_> = result.iter().filter(|t|
            t.p.iter().all(|p| p[0] >= x && p[0] <= x + 1.0)
        ).cloned().collect();
        let component = mesh_from_ptris(&faces, &Mesh::new());
        assert!(crate::exact_topology::strict_closed_mesh(&component),
            "untouched component at x={x} lost its boundary");
        assert!((mesh_volume(&component) - expected_volume).abs() < 1e-8,
            "untouched component at x={x} changed enclosed material");
    }
}

#[test]
fn issue_4627_small_host_leak_defers_with_short_and_ten_km_cutters() {
    let router = GeometryRouter::new();
    let host = framed_box_mesh([0.5; 3], axis_frame(), [0.5; 3]);
    let mut tris = ptris_from_mesh(&host).unwrap();
    let tri = tris.remove(0);
    let [a, b, c] = tri.p;
    let ab = std::array::from_fn(|k| a[k] + 0.001 * (b[k] - a[k]));
    let ac = std::array::from_fn(|k| a[k] + 0.001 * (c[k] - a[k]));
    tris.push(PTri {
        p: [ab, b, c],
        n: tri.n,
    });
    tris.push(PTri {
        p: [ab, c, ac],
        n: tri.n,
    });
    let leaking = mesh_from_ptris(&tris, &host);
    for depth in [1.2, 10_000.0] {
        let cutter = framed_box_mesh([0.5; 3], axis_frame(), [0.125, depth * 0.5, 0.125]);
        assert!(
            router
                .try_prism_cut(&leaking, &ctx_of(vec![box_opening(cutter)]))
                .is_none(),
            "a 5e-7 m² host leak must defer before any open surface volume is read"
        );
    }
}

// #4627: these surface invariants exercise the exact predicates used by
// cut_prism, independently of the fixture regressions through try_prism_cut.
#[test]
fn issue_4627_partition_keeps_relative_clipping_allowance_at_any_origin() {
    for offset in [[0.0; 3], [10_000.0, -20_000.0, 30_000.0]] {
        let mut host = ptris_from_mesh(&framed_box_mesh([0.5; 3], axis_frame(), [0.5; 3])).unwrap();
        for t in &mut host {
            for p in &mut t.p {
                *p = add(*p, offset);
            }
        }
        let mut fragments = host.clone();
        let center = add([0.5; 3], offset);
        for t in &mut fragments {
            for p in &mut t.p {
                *p = add(center, scale(sub(*p, center), 1.0 + 1.0e-8));
            }
        }
        let bounds = host.iter().map(PTri::aabb).collect::<Vec<_>>();
        assert!(
            partition_consistent(&host, &fragments, &[], &bounds),
            "closed clipping error below one part per million must remain admissible"
        );
    }
}

#[test]
fn issue_4627_partition_detects_gap_flux_hidden_at_center_and_diagonal() {
    for offset in [[0.0; 3], [10_000.0, -20_000.0, 30_000.0]] {
        let mut host = ptris_from_mesh(&framed_box_mesh([0.5; 3], axis_frame(), [0.5; 3])).unwrap();
        let mut fragments = host.clone();
        // Equal patches on the centre X/Y planes have opposite area vectors.
        // Their residual vanishes at the centre and along a diagonal probe,
        // but varies across the host's AABB: they cannot be a partition.
        for p in [
            [[0.5, 0.0, 0.0], [0.5, 0.01, 0.0], [0.5, 0.0, 0.002]],
            [[0.0, 0.5, 0.0], [0.01, 0.5, 0.0], [0.0, 0.5, 0.002]],
        ] {
            fragments.push(PTri {
                p,
                n: [[0.0, 0.0, 1.0]; 3],
            });
        }
        for t in host.iter_mut().chain(&mut fragments) {
            for p in &mut t.p {
                *p = add(*p, offset);
            }
        }
        let bounds = host.iter().map(PTri::aabb).collect::<Vec<_>>();
        assert!(!partition_consistent(&host, &fragments, &[], &bounds));
    }
}

#[test]
fn issue_4627_region_envelope_distinguishes_thin_cut_from_tiny_contact() {
    for (half, measurable) in [([0.5, 0.5, 1.0e-7], true), ([0.005, 0.005, 1.0e-7], false)] {
        let faces = ptris_from_mesh(&framed_box_mesh([0.0; 3], axis_frame(), half)).unwrap();
        assert_eq!(
            has_measurable_region(&faces, &[]),
            measurable,
            "equal thickness does not imply equal possible removal"
        );
    }
    let planar = [PTri {
        p: [[0.0; 3], [1.0, 1.0, 0.0], [1.0, 1.0, 1.0]],
        n: [[0.0, 0.0, 1.0]; 3],
    }];
    assert!(
        !has_measurable_region(&planar, &[]),
        "an oblique sheet encloses nothing"
    );
}

#[test]
fn issue_4627_partition_absolute_floor_uses_full_host_extent() {
    let host = ptris_from_mesh(&framed_box_mesh(
        [5.0, 0.5, 5.0e-6],
        axis_frame(),
        [5.0, 0.5, 5.0e-6],
    ))
    .unwrap();
    let bounds = host.iter().map(PTri::aabb).collect::<Vec<_>>();
    // The 10 m host has a 2.331e-9 m³ absolute allowance; its tiny volume
    // makes the relative term smaller. Probe ranges straddle that allowance.
    for (range, accepted) in [(1.8e-9, true), (3.0e-9, false)] {
        let mut fragments = host.clone();
        fragments.push(PTri {
            p: [
                [5.0, 0.0, 0.0],
                [5.0, 1.0, 0.0],
                [5.0, 0.0, range * 6.0 / 10.0],
            ],
            n: [[1.0, 0.0, 0.0]; 3],
        });
        assert_eq!(
            partition_consistent(&host, &fragments, &[], &bounds),
            accepted
        );
    }
}

#[test]
fn issue_4627_production_rejects_removal_larger_than_committed_cutter() {
    use crate::world_frame_fixture::{placed_box_mesh, WORLD_FRAME_CASES};
    let router = GeometryRouter::new();
    for case in WORLD_FRAME_CASES {
        let host = placed_box_mesh(case, [0.0; 3], [1.0; 3]);
        let mut triangles = ptris_from_mesh(&host).unwrap();
        // A nested outward shell passes the directed edge audit but double-counts
        // material. Keep a disjoint component outside the cutter so this reaches
        // the final subtraction audit rather than the engulfing-cutter preflight.
        let insets = [0.05, 0.1, 0.15];
        for inset in insets {
            triangles.extend(
                ptris_from_mesh(&placed_box_mesh(case, [inset; 3], [1.0 - inset; 3])).unwrap(),
            );
        }
        triangles.extend(
            ptris_from_mesh(&placed_box_mesh(case, [2.0, 0.25, 0.25], [2.1, 0.75, 0.75])).unwrap(),
        );
        let invalid_host = mesh_from_ptris(&triangles, &host);
        assert!(directed_closed(&invalid_host));
        let opening = box_opening(placed_box_mesh(case, [-0.01; 3], [1.01; 3]));
        let mut prism = prepare_prism(&opening, &invalid_host).expect("fixed box prism");
        let bounds = triangles.iter().map(PTri::aabb).collect::<Vec<_>>();
        extend_prism_caps(&mut prism, &triangles, &bounds);
        extend_profile_edges(&mut prism, &triangles, &bounds);
        let removed = 1.0 + insets.iter().map(|d| (1.0 - 2.0 * d).powi(3)).sum::<f64>();
        // The explicit shell volumes exceed the independently extended cutter
        // by >0.68 m³. 0.001 m³ already exceeds the two surfaces' grid noise.
        assert!(removed > prism.volume() + 0.001);
        assert!(
            router
                .try_prism_cut(&invalid_host, &ctx_of(vec![opening]))
                .is_none(),
            "{case:?}: an audited surface cannot remove more than the committed cutter"
        );
    }
}

#[test]
fn issue_4627_final_volume_bounds_reject_growth_and_host_over_removal() {
    use crate::world_frame_fixture::{placed_box_mesh, WORLD_FRAME_CASES};
    for case in WORLD_FRAME_CASES {
        let host = placed_box_mesh(case, [0.0; 3], [1.0; 3]);
        let valid = placed_box_mesh(case, [0.0; 3], [0.75, 1.0, 1.0]);
        assert!(result_volume_within_bounds(&host, &valid, 0.25));
        let grown = placed_box_mesh(case, [0.0; 3], [1.125, 1.0, 1.0]);
        assert!(directed_closed(&grown));
        assert!(!result_volume_within_bounds(&host, &grown, 0.25));
        let mut inverted = placed_box_mesh(case, [0.0; 3], [0.5; 3]);
        for tri in inverted.indices.chunks_exact_mut(3) {
            tri.swap(1, 2);
        }
        assert!(directed_closed(&inverted));
        assert!(
            !result_volume_within_bounds(&host, &inverted, 10_000.0),
            "a long cutter must not permit removal beyond the entire host"
        );
    }
}

// ───────────── strip lift, pool overflow, merge order, floor index ─────────────

/// Axis-aligned stack of rectangular slabs (`(lo, hi)` per slab) on depth
/// `planes`, in the identity `(u, v, d)` basis.
fn rect_stack(planes: &[f64], rects: &[(V2, V2)]) -> PrismFrame {
    let mut bb = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for (lo, hi) in rects {
        for k in 0..2 {
            bb.0[k] = bb.0[k].min(lo[k]);
            bb.1[k] = bb.1[k].max(hi[k]);
        }
    }
    PrismFrame {
        u: [1.0, 0.0, 0.0],
        v: [0.0, 1.0, 0.0],
        d: [0.0, 0.0, 1.0],
        planes: planes.to_vec(),
        profiles: rects
            .iter()
            .map(|(lo, hi)| vec![*lo, [hi[0], lo[1]], *hi, [lo[0], hi[1]]])
            .collect(),
        slab_area: rects.iter().map(|(lo, hi)| (hi[0] - lo[0]) * (hi[1] - lo[1])).collect(),
        slab_interior: rects
            .iter()
            .map(|(lo, hi)| [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5])
            .collect(),
        bb,
    }
}

/// Closed axis-aligned host box `[lo, hi]` as f64 triangles.
fn host_box(lo: V3, hi: V3) -> Vec<PTri> {
    let center = std::array::from_fn(|k| (lo[k] + hi[k]) * 0.5);
    let half = std::array::from_fn(|k| (hi[k] - lo[k]) * 0.5);
    ptris_from_mesh(&framed_box_mesh(center, axis_frame(), half)).expect("closed box")
}

/// Crossing reveal seams on a SIDE STRIP intersect in the strip's own
/// `(s, w)` coordinates; that crossing must lift onto the strip plane, not be
/// read as a cap-plane `(u, v)` point (which put it 4.6 m away at
/// `[1.0, 0.5, 0.0]`) (#14048).
#[test]
fn strip_seam_crossing_lifts_onto_the_strip_plane() {
    use super::caps::{build_face_cap, cap_plane_breakpoints};
    use super::face::Seam;
    let pf = rect_stack(&[0.0, 1.0], &[([2.0, 3.0], [4.0, 5.0])]);
    let host = host_box([-10.0; 3], [10.0; 3]);
    let aabbs: Vec<(V3, V3)> = host.iter().map(PTri::aabb).collect();
    // Strip i = 1 runs from (4, 3) to (4, 5) along +v: s ∈ [0, 2], w ∈ [0, 1].
    let lift_s = |s: f64, w: f64| pf.lift(4.0, 3.0 + s, w);
    let seam = |a: V2, b: V2| Seam { a3: lift_s(a[0], a[1]), b3: lift_s(b[0], b[1]), a2: a, b2: b };
    let seams = [seam([0.2, 0.2], [1.8, 0.8]), seam([0.2, 0.8], [1.8, 0.2])];
    let plane_pts: Vec<Vec<V2>> = (0..2).map(|j| cap_plane_breakpoints(&pf, j)).collect();
    let mut caps = Vec::new();
    assert!(build_face_cap(
        &pf,
        Face::Strip { k: 0, i: 1 },
        &seams,
        &plane_pts,
        &host,
        &aabbs,
        &mut caps
    ));
    assert!(!caps.is_empty(), "a strip inside the host must emit its reveal");
    for p in caps.iter().flat_map(|t| t.p) {
        assert!((p[0] - 4.0).abs() <= 1.0e-9, "strip cap vertex {p:?} left the x = 4 strip plane");
    }
    let crossing = [4.0, 4.0, 0.5];
    assert!(
        caps.iter().flat_map(|t| t.p).any(|p| (0..3).all(|k| (p[k] - crossing[k]).abs() <= 1.0e-9)),
        "the seam crossing must be a strip-plane vertex at {crossing:?}"
    );
}

/// A coordinate whose grid cell saturates `i64` must intern without
/// overflowing the neighbour offset, and still dedup / separate correctly
/// (#14048).
#[test]
fn point_pool_interns_saturated_cells_without_overflow() {
    use super::cap_cdt::PointPool;
    let mut pool = PointPool::new(1.0e-9);
    let n = [0.0, 0.0, 1.0];
    let far = pool.intern([1.0e300, -1.0e300], [0.0; 3], n);
    assert_eq!(pool.intern([1.0e300, -1.0e300], [1.0; 3], n), far);
    let mirrored = pool.intern([-1.0e300, 1.0e300], [0.0; 3], n);
    assert_ne!(mirrored, far, "opposite grid ends must not merge");
    assert_eq!(pool.pts3[far], [0.0; 3], "first-seen 3D point stays canonical");
}

/// Welding within `8 * SNAP_GRID` must not stitch a slab THINNER than the
/// weld (a 110 µm cutter is admitted) into non-monotonic planes (#14048).
#[test]
fn try_merge_prisms_refuses_a_slab_thinner_than_the_weld() {
    let a = rect_stack(&[0.0, 1.0], &[([0.0, 0.0], [1.0, 1.0])]);
    let thin = rect_stack(&[0.99988, 0.99999], &[([0.1, 0.1], [0.9, 0.9])]);
    assert!(try_merge_prisms(&a, &thin, 1.0e-9).is_none());
    assert!(try_merge_prisms(&thin, &a, 1.0e-9).is_none());
    // A genuine stack across the same weld still merges, monotonically.
    let next = rect_stack(&[1.0 + 1.0e-5, 1.5], &[([0.1, 0.1], [0.9, 0.9])]);
    for (x, y) in [(&a, &next), (&next, &a)] {
        let m = try_merge_prisms(x, y, 1.0e-9).expect("abutting stacks merge");
        assert_eq!(m.planes, vec![0.0, 1.0, 1.5]);
    }
}

/// `ExistingFloors` is indexed by stack end. On a two-slab pocket whose TOP
/// floor is retained, the interior step cap (j = 1) must still be built and
/// the top cap (j = 2), not j = 1, skipped (#14048). Latent in production:
/// `adjust_paired_cap` returns `[None; 2]` for multi-slab stacks.
#[test]
fn retained_top_floor_skips_the_top_cap_of_a_stepped_stack() {
    let pf = rect_stack(&[0.0, 0.5, 1.0], &[([1.0, 1.0], [2.0, 2.0]), ([0.0, 0.0], [3.0, 3.0])]);
    let host = host_box([-5.0, -5.0, 0.25], [5.0, 5.0, 2.0]);
    let top: Vec<usize> = (0..host.len()).filter(|&i| host[i].p.iter().all(|p| p[2] == 2.0)).collect();
    assert_eq!(top.len(), 2);
    let out = cut_prism(&host, &pf, [None, Some([top[0], top[1]])]).expect("pocket cut");
    let on_plane = |z: f64| out.iter().filter(|t| t.p.iter().all(|p| p[2] == z)).count();
    assert!(on_plane(0.5) > 0, "the exposed step shoulder (cap j = 1) must be built");
    assert_eq!(on_plane(1.0), 0, "the retained top floor must replace cap j = 2");
}

/// The crossing cache must key a vertex stored as `-0.0` by one triangle and
/// `+0.0` by its neighbour identically, so both get the same crossing bits
/// (#14048).
#[test]
fn cached_crossing_folds_negative_zero_for_shared_edges() {
    use super::face::{cached_crossing, CrossCache};
    let mut cache = CrossCache::default();
    let (m, c) = ([0.0, 0.0, 1.0], 0.3);
    let b = [0.7, 0.9, 1.0];
    let p_neg = cached_crossing(&mut cache, 0, m, c, [-0.0, 0.1, 0.0], b);
    let p_pos = cached_crossing(&mut cache, 0, m, c, b, [0.0, 0.1, 0.0]);
    assert_eq!(p_neg.map(f64::to_bits), p_pos.map(f64::to_bits));
    assert_eq!(cache.len(), 1);
}

/// A zero-length strip edge has no along-edge axis: its face coordinates
/// must stay finite instead of dividing by zero (#14048).
#[test]
fn face_coords_of_a_degenerate_strip_stay_finite() {
    use super::face::face_coords;
    let mut pf = rect_stack(&[0.0, 1.0], &[([0.0, 0.0], [1.0, 1.0])]);
    pf.profiles[0].insert(2, [1.0, 0.0]);
    assert_eq!(face_coords(&pf, Face::Strip { k: 0, i: 1 }, [1.0, 0.0, 0.5]), [0.0, 0.5]);
}

/// The probe's fixed ray leaves the host through a face diagonal. Both triangles
/// there used to count the crossing, so the probe read as outside.
#[test]
fn a_probe_whose_ray_meets_a_face_diagonal_is_inside_the_host() {
    let corner = [987.0, 255.0, 2517.0].map(|c| c / 1024.0);
    let tris: Vec<PTri> = crate::kernel::arrangement::box_mesh([0.0; 3], corner)
        .into_iter()
        .map(|p| PTri { p, n: [[0.0; 3]; 3] })
        .collect();
    let aabbs: Vec<_> = tris.iter().map(PTri::aabb).collect();
    assert!(extension::point_inside(&tris, &aabbs, [649.0, 17.0, 2007.0].map(|c| c / 1024.0)));
}

/// #13373. An off-centre rebate makes the two depths and both width and
/// height matter. Reversing the depth axis must not change the step area.
#[test]
fn asymmetric_rebate_exposes_only_the_difference_of_adjacent_profiles_13373() {
    let router = GeometryRouter::new();
    let host = wall([0.; 3], axis_frame());
    let outer = ([-0.75, -0.5], [0.75, 0.5]);
    let inner = ([-0.25, -0.25], [0.5, 0.25]);
    for sign in [1., -1.] {
        let step = sign * 0.05;
        let mut cutter = stepped_cutter(outer, inner, -0.25, 0.05, 0.25);
        if sign < 0. {
            // The fixture builder winds the rebate toward +Y. Rotate the
            // complete solid by half a turn to preserve outward winding.
            for p in cutter.positions.chunks_exact_mut(3).chain(cutter.normals.chunks_exact_mut(3)) {
                p[0] = -p[0];
                p[1] = -p[1];
            }
        }
        assert!(watertight(&cutter));
        let (lo, hi) = cutter.bounds();
        let ctx = ctx_of(vec![CutterKind::NonRectangular(
            cutter,
            lo.cast(),
            hi.cast(),
            Some(Vector3::new(0., sign, 0.)),
        )]);
        let (cut, residual) = router.try_prism_cut(&host, &ctx)
            .unwrap_or_else(|| panic!("step at {step} deferred: {:?}", take_prism_defers()));
        assert!(residual.is_none());
        assert!(watertight(&cut));
        let removed = mesh_volume(&host) - mesh_volume(&cut);
        assert!((removed - (1.5 * 0.20 + 0.375 * 0.10)).abs() < 2e-5);

        // The reveal at the shared plane has area 1.5 − 0.375. Signed area
        // distinguishes missing triangles from a reversed reveal.
        let mut area = 0.;
        for tri in cut.indices.chunks_exact(3) {
            let point = |i: u32| {
                let xyz = &cut.positions[3 * i as usize..];
                Point3::new(xyz[0] as f64, xyz[1] as f64, xyz[2] as f64)
            };
            let (a, b, c) = (point(tri[0]), point(tri[1]), point(tri[2]));
            if [a, b, c].iter().all(|p| (p.y - step).abs() < 1e-6) {
                area += (b - a).cross(&(c - a)).y * 0.5;
            }
        }
        assert!((area + sign * 1.125).abs() < 2e-5, "{area}");
    }
}

/// Helper: `(pos_z_area, neg_z_area)` of triangles on horizontal plane `z0`
/// whose centroids lie strictly inside `(lo[0]..hi[0]) × (lo[1]..hi[1])`.
fn horizontal_footprint_areas(tris: &[PTri], z0: f64, lo: [f64; 2], hi: [f64; 2]) -> (f64, f64) {
    let (mut pos, mut neg) = (0.0, 0.0);
    for t in tris {
        if !t.p.iter().all(|p| (p[2] - z0).abs() < 1.0e-6) {
            continue;
        }
        let cx = (t.p[0][0] + t.p[1][0] + t.p[2][0]) / 3.0;
        let cy = (t.p[0][1] + t.p[1][1] + t.p[2][1]) / 3.0;
        if cx <= lo[0] || cx >= hi[0] || cy <= lo[1] || cy >= hi[1] {
            continue;
        }
        let e1 = [t.p[1][0] - t.p[0][0], t.p[1][1] - t.p[0][1]];
        let e2 = [t.p[2][0] - t.p[0][0], t.p[2][1] - t.p[0][1]];
        let signed = 0.5 * (e1[0] * e2[1] - e1[1] * e2[0]);
        if signed > 0.0 {
            pos += signed;
        } else {
            neg += -signed;
        }
    }
    (pos, neg)
}

/// Flush `-d` lower skin with lower cap extension blocked by a disjoint body
/// inside the footprint must still register a coplanar hit and leave the
/// recess mouth open (neither retained `-Z` skin nor opposing `+Z` cap).
#[test]
fn coplanar_cut_prism_mode_lower_cap_removes_minus_d_skin_without_opposing_cap() {
    use super::cut::cut_prism_mode;
    use super::extension::extend_prism_caps_mode;

    let mut host = host_box([0.0, 0.0, 0.0], [4.0, 4.0, 1.0]);
    host.extend(host_box([1.5, 1.5, -0.03], [2.5, 2.5, -0.02]));
    let aabbs: Vec<(V3, V3)> = host.iter().map(PTri::aabb).collect();

    let mut pf = rect_stack(&[0.0, 0.5], &[([1.0, 1.0], [3.0, 3.0])]);
    let mut used_ext = false;
    let existing = extend_prism_caps_mode(&mut pf, &host, &aabbs, true, &mut used_ext);
    assert!(
        pf.d0().abs() < 1.0e-12,
        "disjoint blocker must keep lower cap at z=0, got {}",
        pf.d0()
    );

    let out = cut_prism_mode(&host, &pf, existing, true, &mut used_ext)
        .expect("cut_prism_mode succeeds");
    assert!(used_ext, "flush -d lower skin must register a coplanar hit");

    let (pos_z, neg_z) = horizontal_footprint_areas(&out, 0.0, [1.0, 1.0], [3.0, 3.0]);
    assert!(
        pos_z < 1.0e-6 && neg_z < 1.0e-6,
        "recess mouth at z=0 must have neither opposing +Z cap nor retained -Z skin (got +Z={pos_z}, -Z={neg_z})"
    );
}

/// Cutting two touching boxes from below up to their shared z=1 interface must
/// remove the lower box's `+Z` top inside the footprint, retain the upper
/// box's `-Z` bottom once, and suppress any duplicate `-Z` reveal cap.
#[test]
fn coplanar_cut_prism_mode_touching_boxes_suppresses_duplicate_minus_z_cap() {
    use super::cut::cut_prism_mode;
    use super::extension::extend_prism_caps_mode;

    let mut host = host_box([0.0, 0.0, 0.0], [4.0, 4.0, 1.0]);
    host.extend(host_box([0.0, 0.0, 1.0], [4.0, 4.0, 2.0]));
    let aabbs: Vec<(V3, V3)> = host.iter().map(PTri::aabb).collect();

    let mut pf = rect_stack(&[-0.5, 1.0], &[([1.0, 1.0], [3.0, 3.0])]);
    let mut used_ext = false;
    let _ = extend_prism_caps_mode(&mut pf, &host, &aabbs, true, &mut used_ext);
    assert!(
        (pf.d1() - 1.0).abs() < 1.0e-12,
        "touching upper box must keep upper cap at z=1, got {}",
        pf.d1()
    );

    let out = cut_prism_mode(&host, &pf, [None; 2], true, &mut used_ext)
        .expect("cut_prism_mode succeeds");
    assert!(used_ext, "coplanar touching interface must register a coplanar hit");

    let (pos_z, neg_z) = horizontal_footprint_areas(&out, 1.0, [1.0, 1.0], [3.0, 3.0]);
    assert!(
        pos_z < 1.0e-6,
        "lower box +Z top inside footprint must be removed (got +Z={pos_z})"
    );
    assert!(
        (neg_z - 4.0).abs() < 1.0e-5,
        "upper box -Z face must appear once (4.0 m2), not duplicated (got -Z={neg_z})"
    );
}
