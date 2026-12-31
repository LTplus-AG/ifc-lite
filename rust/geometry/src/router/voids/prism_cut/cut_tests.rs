// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for tilted step-edge recovery and strip snapping in [`super`].

use super::super::kit::cross;
use super::super::ptri::ptris_from_mesh;
use super::*;
use crate::{extrude_profile, Point2, Profile2D};
use nalgebra::Matrix4;

fn tilted_axes(turn_deg: f64, pitch_deg: f64) -> [V3; 3] {
    let (sin, cos) = turn_deg.to_radians().sin_cos();
    let (rise, run) = pitch_deg.to_radians().sin_cos();
    [
        [cos, sin, 0.0],
        [-sin * run, cos * run, rise],
        [sin * rise, -cos * rise, run],
    ]
}

fn tilted_prism(turn_deg: f64, pitch_deg: f64) -> PrismFrame {
    let [u, v, d] = tilted_axes(turn_deg, pitch_deg);
    PrismFrame {
        u,
        v,
        d,
        planes: vec![-0.4, 0.05],
        profiles: vec![vec![[-0.35, 0.45], [0.15, 0.45], [0.15, 0.95], [-0.35, 0.95]]],
        slab_area: vec![0.25],
        slab_interior: vec![[-0.1, 0.7]],
        bb: ([-0.35, 0.45], [0.15, 0.95]),
    }
}

fn round_f32(p: V3) -> V3 {
    [p[0] as f32 as f64, p[1] as f32 as f64, p[2] as f32 as f64]
}

fn tri_with_positions(p: [V3; 3]) -> PTri {
    PTri { p, n: [[0.0, 0.0, 1.0]; 3] }
}

fn cross2(a: V2, b: V2, c: V2) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn ray_depths(pf: &PrismFrame, tris: &[PTri], at: V2) -> Vec<f64> {
    let mut hits = Vec::new();
    for t in tris {
        let [a, b, c] = t.p.map(|p| pf.to2(p));
        let area = cross2(a, b, c);
        if area.abs() < 1.0e-12 {
            continue;
        }
        let w0 = cross2(at, b, c) / area;
        let w1 = cross2(a, at, c) / area;
        let w2 = cross2(a, b, at) / area;
        if w0 > 0.0 && w1 > 0.0 && w2 > 0.0 {
            hits.push(
                w0 * dot(t.p[0], pf.d) + w1 * dot(t.p[1], pf.d) + w2 * dot(t.p[2], pf.d),
            );
        }
    }
    hits.sort_by(f64::total_cmp);
    hits
}

fn signed_volume(tris: &[PTri]) -> f64 {
    tris.iter()
        .map(|t| dot(t.p[0], cross(t.p[1], t.p[2])) / 6.0)
        .sum()
}

/// #14980: on a pitched, turned stepped slab, f32 rounding puts the riser's two
/// cap vertices on opposite sides of the cap plane. `step_edge` recovers the
/// mixed-sign riser edge, rejects a pair strictly on the inner side, and scales
/// its roundoff bound with vertex/cutter coordinates rather than cap depth.
#[test]
fn step_edge_accepts_mixed_sign_and_scales_with_coordinates_14980() {
    let pf = tilted_prism(33.0, 10.0);
    let band = coplanar_band(&pf);
    let cutter_mag = pf.corner_mag().max(pf.d0().abs()).max(pf.d1().abs());

    let p_neg = round_f32(pf.lift(0.0, -1.25, -0.4));
    let p_pos = round_f32(pf.lift(0.0, 1.25, -0.4));
    let p_far = round_f32(pf.lift(0.0, -1.25, -0.6));
    let riser = tri_with_positions([p_neg, p_pos, p_far]);
    let dist = riser.p.map(|p| dot(p, pf.d) - pf.planes[0]);
    assert!(
        (dist[0] > 0.0) != (dist[1] > 0.0) && dist[2] < -band,
        "premise: tilted riser cap vertices straddle cap plane with opposite signs: {dist:?}"
    );

    let roundoff = cap_roundoff(&riser.p, cutter_mag, band);
    assert_eq!(
        step_edge(&pf, Face::Cap { j: 0 }, &riser, dist, band, roundoff),
        Some([(riser.p[0], 2), (riser.p[1], 1)])
    );
    // Both near vertices strictly on the inner side defer to the strict chord.
    assert!(step_edge(&pf, Face::Cap { j: 0 }, &riser, [1.0e-8, 2.0e-8, -0.2], band, roundoff).is_none());
    // Symmetric check on the top outer cap (sign = +1, inner is dist < 0).
    assert_eq!(
        step_edge(&pf, Face::Cap { j: 1 }, &riser, [-1.0e-8, 1.0e-8, 0.2], band, roundoff),
        Some([(riser.p[0], 2), (riser.p[1], 1)])
    );
    assert!(step_edge(&pf, Face::Cap { j: 1 }, &riser, [-1.0e-8, -2.0e-8, 0.2], band, roundoff).is_none());

    // Shift 100 m along `pf.v` while keeping cap depths at [-0.4, 0.05]:
    // roundoff scales with coordinate magnitude, not cap depth, and caps at `band`.
    let shift = scale(pf.v, 100.0);
    let shifted = tri_with_positions(riser.p.map(|p| add(p, shift)));
    let far_roundoff = cap_roundoff(&shifted.p, cutter_mag, band);
    // At this turn and pitch the positive-v endpoint has the largest
    // world component (Y, about 83.68 m), even after the 100 m shift.
    let expected = shifted.p[1][1] * crate::math::tol::F32_ULP_SCALE;
    assert!(roundoff < expected && expected < band);
    assert_eq!(far_roundoff, expected);
    let distant = riser.p.map(|p| add(p, scale(pf.v, 1_000.0)));
    assert_eq!(cap_roundoff(&distant, cutter_mag, band), band);
    assert!(step_edge(&pf, Face::Cap { j: 0 }, &shifted, [5.0e-6, -5.0e-6, -0.2], band, far_roundoff).is_some());
    assert!(step_edge(&pf, Face::Cap { j: 0 }, &shifted, [2.0 * band, 0.0, -0.2], band, far_roundoff).is_none());
}

/// #14980: on tilted axes a flush underside's strip chord has unequal endpoint
/// depths drifting across the cap plane. `clip_chord` snaps the strip range
/// within coordinate-magnitude roundoff without moving any 3D point.
#[test]
fn strip_clip_snaps_tilted_flush_chord_within_roundoff_14980() {
    let pf = tilted_prism(33.0, 10.0);
    let band = coplanar_band(&pf);
    let cutter_mag = pf.corner_mag().max(pf.d0().abs()).max(pf.d1().abs());
    let strip = Face::Strip { k: 0, i: 0 };

    for (dw0, dw1) in [(-6.0e-9, 1.0e-8), (-6.0e-9, -1.2e-8)] {
        let q0 = pf.lift(-0.30, 0.45, -0.4 + dw0);
        let q1 = pf.lift(0.10, 0.45, -0.4 + dw1);
        assert_ne!(dot(q0, pf.d).to_bits(), dot(q1, pf.d).to_bits(), "premise: unequal strip depths");
        let tol = cap_roundoff(&[q0, q1], cutter_mag, band);
        let mut segs = Vec::new();
        let mut edge_pts: [Vec<V3>; 3] = Default::default();
        let snapped = clip_chord(&pf, 2, strip, [(q0, 0), (q1, 1)], &mut segs, &mut edge_pts, Some(tol));
        assert!(snapped, "expected strip snap for ({dw0:e}, {dw1:e})");
        assert_eq!(segs, vec![(2, q0, q1)], "full chord preserved without moving points");
        assert_eq!(edge_pts[0], vec![q0]);
        assert_eq!(edge_pts[1], vec![q1]);
    }

    // Outside tolerance or non-extended pass must not snap an outside chord.
    let q0 = pf.lift(-0.30, 0.45, -0.4 - 6.0e-9);
    let q1 = pf.lift(0.10, 0.45, -0.4 - 1.2e-8);
    let mut segs = Vec::new();
    let mut edge_pts: [Vec<V3>; 3] = Default::default();
    assert!(!clip_chord(&pf, 2, strip, [(q0, 0), (q1, 1)], &mut segs, &mut edge_pts, None));
    assert!(segs.is_empty() && edge_pts.iter().all(Vec::is_empty));

    let far0 = pf.lift(-0.30, 0.45, -0.4 - 2.0 * band);
    let far1 = pf.lift(0.10, 0.45, -0.4 - 2.0 * band);
    let tol = cap_roundoff(&[far0, far1], cutter_mag, band);
    assert!(!clip_chord(&pf, 2, strip, [(far0, 0), (far1, 1)], &mut segs, &mut edge_pts, Some(tol)));
    assert!(segs.is_empty() && edge_pts.iter().all(Vec::is_empty));
}

/// #14980: end-to-end `cut_prism_mode` on a 33°-turned, 10°-pitched stepped
/// slab whose f32 riser vertices straddle the lower cap plane exposes the thin
/// exit cleanly and keeps the thick recess floor and volume.
#[test]
fn cut_prism_mode_exposes_thin_exit_on_mixed_sign_tilted_step_14980() {
    let pf = tilted_prism(33.0, 10.0);
    let [ax, ay, az] = [pf.u, pf.v, pf.d];
    let profile = Profile2D::new(vec![
        Point2::new(-1.25, -0.4),
        Point2::new(0.0, -0.4),
        Point2::new(0.0, -0.6),
        Point2::new(1.25, -0.6),
        Point2::new(1.25, 0.0),
        Point2::new(-1.25, 0.0),
    ]);
    let xform = Matrix4::new(
        ax[0], az[0], -ay[0], 1.25 * ay[0],
        ax[1], az[1], -ay[1], 1.25 * ay[1],
        ax[2], az[2], -ay[2], 1.25 * ay[2],
        0.0, 0.0, 0.0, 1.0,
    );
    let host = extrude_profile(&profile, 2.5, Some(xform)).expect("stepped slab extrudes");
    let tris = ptris_from_mesh(&host).expect("host promotes to PTri");

    let band = coplanar_band(&pf);
    let cutter_mag = pf.corner_mag().max(pf.d0().abs()).max(pf.d1().abs());
    let has_mixed_riser = tris.iter().any(|t| {
        let dist = t.p.map(|p| dot(p, pf.d) - pf.planes[0]);
        let roundoff = cap_roundoff(&t.p, cutter_mag, band);
        dist.iter().position(|&d| -d > band).is_some_and(|far| {
            let (i, j) = ((far + 1) % 3, (far + 2) % 3);
            dist[i].abs() <= roundoff
                && dist[j].abs() <= roundoff
                && (dist[i] > 0.0) != (dist[j] > 0.0)
        })
    });
    assert!(has_mixed_riser, "premise: host contains a mixed-sign tilted riser triangle");

    let mut used_ext = false;
    let out = cut_prism_mode(&tris, &pf, [None; 2], true, &mut used_ext)
        .expect("mixed-sign tilted step cut succeeds");
    assert!(used_ext);

    // Thin exit must have no skin left over it; thick part keeps its -0.6..-0.4 solid.
    let thin_hits = ray_depths(&pf, &out, [-0.173, 0.631]);
    assert!(thin_hits.is_empty(), "skin left over thin exit: {thin_hits:?}");
    let thick_hits = ray_depths(&pf, &out, [0.061, 0.631]);
    assert_eq!(thick_hits.len(), 2, "expected floor and underside in thick part: {thick_hits:?}");
    assert!((thick_hits[0] - (-0.6)).abs() < 1.0e-4, "thick underside moved: {thick_hits:?}");
    assert!((thick_hits[1] - (-0.4)).abs() < 1.0e-4, "thick recess floor moved: {thick_hits:?}");

    let vol = signed_volume(&out);
    assert!((vol - 3.025).abs() < 1.0e-4, "expected 3.025 m3, got {vol} m3");
}

/// Wall #144 of the BIMcollab model: a stepped door cutter whose inner step lies
/// on a host face. The slabs on both sides share that plane, so a chord a few
/// nanometres past it belongs to the other slab. Snapped onto the step, it was
/// cut twice. Only the two outer ends of the prism snap.
#[test]
fn strip_clip_does_not_snap_to_the_inner_step_of_a_stepped_cutter() {
    let mut pf = tilted_prism(33.0, 10.0);
    pf.planes = vec![-0.4, -0.2, 0.05];
    pf.profiles.push(vec![[-0.55, 0.45], [0.35, 0.45], [0.35, 1.15], [-0.55, 1.15]]);
    pf.slab_area.push(0.63);
    pf.slab_interior.push([-0.1, 0.8]);
    pf.bb = ([-0.55, 0.45], [0.35, 1.15]);
    let band = coplanar_band(&pf);
    let cutter_mag = pf.corner_mag().max(pf.d0().abs()).max(pf.d1().abs());

    // Slab, plane, side of the plane, then: is the chord kept, was it snapped?
    for (k, plane, side, kept, snaps) in [
        (0, -0.2, 1.0, false, false),
        (1, -0.2, -1.0, false, false),
        (0, -0.2, -1.0, true, false),
        (1, -0.2, 1.0, true, false),
        (0, -0.4, -1.0, true, true),
        (1, 0.05, 1.0, true, true),
    ] {
        let row = format!("slab {k}, plane {plane}, side {side}");
        let q0 = pf.lift(-0.30, 0.45, plane + side * 6.0e-9);
        let q1 = pf.lift(0.10, 0.45, plane + side * 1.2e-8);
        let tol = cap_roundoff(&[q0, q1], cutter_mag, band);
        for q in [q0, q1] {
            let off = (dot(q, pf.d) - plane) * side;
            assert!(off > 0.0 && off <= tol, "premise: {row}: {off:e} is not within {tol:e}");
        }
        let mut segs = Vec::new();
        let mut edge_pts: [Vec<V3>; 3] = Default::default();
        let strip = Face::Strip { k, i: 0 };
        let snapped = clip_chord(&pf, 2, strip, [(q0, 0), (q1, 1)], &mut segs, &mut edge_pts, Some(tol));
        assert_eq!(snapped, snaps, "{row}");
        if kept {
            assert_eq!(segs, vec![(2, q0, q1)], "{row}");
            assert_eq!(edge_pts, [vec![q0], vec![q1], vec![]], "{row}");
        } else {
            assert!(segs.is_empty() && edge_pts.iter().all(Vec::is_empty), "{row}: cut twice");
        }
    }
}
