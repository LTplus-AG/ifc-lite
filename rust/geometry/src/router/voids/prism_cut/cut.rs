// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The prism cut: subtract a stepped solid from the host triangle list, or
//! return the defer reason that sends the opening to the exact kernel.

use super::caps::{build_face_cap_mode, cap_plane_breakpoints};
use super::checks::{has_measurable_region, partition_consistent};
use super::coplanar::{
    coplanar_band, host_tri_inside_cutter, tri_unit_normal, COPLANAR_NORMAL_COS,
};
use super::decompose::decompose_tri;
use super::face::{cached_crossing, face_plane, CrossCache, Seam};
use super::frame::{cap_xor, stack_faces, Face, PrismFrame};
use super::kit::{add, dot, lerp, scale, V2, V3};
use super::plane2::seg_cross_param;
use super::paired_cap::ExistingFloors;
use super::ptri::PTri;

/// Subtract the stepped solid `pf` from the host triangle list. `Err(defer
/// index)` ⇒ a gate or self-check failed ⇒ the caller must leave the host
/// untouched and route this opening to the exact kernel.
pub(super) fn cut_prism(
    tris: &[PTri], pf: &PrismFrame, existing_floors: ExistingFloors,
) -> Result<Vec<PTri>, usize> {
    cut_prism_mode(tris, pf, existing_floors, false, &mut false)
}

/// Quick reject: depth interval and 2D bbox versus the overall prism bbox.
#[inline]
fn tri_outside_prism_bounds(t: &PTri, pf: &PrismFrame, pad: f64) -> bool {
    let w0 = dot(t.p[0], pf.d);
    let w1 = dot(t.p[1], pf.d);
    let w2 = dot(t.p[2], pf.d);
    if w0.max(w1).max(w2) < pf.d0() - pad || w0.min(w1).min(w2) > pf.d1() + pad {
        return true;
    }
    let q0 = pf.to2(t.p[0]);
    let q1 = pf.to2(t.p[1]);
    let q2 = pf.to2(t.p[2]);
    let lo = [q0[0].min(q1[0]).min(q2[0]), q0[1].min(q1[1]).min(q2[1])];
    let hi = [q0[0].max(q1[0]).max(q2[0]), q0[1].max(q1[1]).max(q2[1])];
    hi[0] < pf.bb.0[0] - pad
        || lo[0] > pf.bb.1[0] + pad
        || hi[1] < pf.bb.0[1] - pad
        || lo[1] > pf.bb.1[1] + pad
}

#[inline(never)]
pub(super) fn cut_prism_mode(
    tris: &[PTri],
    pf: &PrismFrame,
    existing_floors: ExistingFloors,
    extended: bool,
    used_ext: &mut bool,
) -> Result<Vec<PTri>, usize> {
    let faces = stack_faces(pf);
    if faces.len() > u16::MAX as usize {
        return Err(7);
    }
    let mut planes: Vec<(V3, f64)> = Vec::with_capacity(faces.len());
    for &face in &faces {
        planes.push(face_plane(pf, face).ok_or(7usize)?);
    }

    let aabbs: Vec<(V3, V3)> = tris.iter().map(PTri::aabb).collect();
    let band = coplanar_band(pf);
    let cutter_mag = pf.corner_mag().max(pf.d0().abs()).max(pf.d1().abs());
    let pad = if extended { band } else { 0.0 };
    let mut cache: CrossCache = CrossCache::default();

    let mut out: Vec<PTri> = Vec::with_capacity(tris.len() + 16);
    let mut inside: Vec<PTri> = Vec::new();
    let mut seams: Vec<Vec<Seam>> = (0..faces.len()).map(|_| Vec::new()).collect();
    let mut coplanar_hits: Vec<(usize, usize)> = Vec::new();
    let mut coplanar_faces: Vec<Face> = Vec::new();
    let mut any_cut = false;

    for (index, t) in tris.iter().enumerate() {
        if existing_floors.iter().flatten().any(|floor| floor.contains(&index))
            || tri_outside_prism_bounds(t, pf, pad)
        {
            out.push(t.clone());
            continue;
        }

        // Gather T ∩ ∂solid seam sub-segments + T-edge subdivision points.
        let mut segs: Vec<(usize, V3, V3)> = Vec::new(); // (face idx, a3, b3)
        let mut edge_pts: [Vec<V3>; 3] = Default::default();
        let mut tri_n: Option<Option<V3>> = None;
        let roundoff = cap_roundoff(&t.p, cutter_mag, band);
        let snap_tol = extended.then_some(roundoff);
        coplanar_faces.clear();
        for (fi, (&face, &(m, c))) in faces.iter().zip(&planes).enumerate() {
            let dist = t.p.map(|p| dot(p, m) - c);
            if extended && dist.iter().all(|d| d.abs() <= band) {
                if let Some(tn) = *tri_n.get_or_insert_with(|| tri_unit_normal(t)) {
                    if dot(tn, m).abs() > COPLANAR_NORMAL_COS {
                        coplanar_faces.push(face);
                        coplanar_hits.push((fi, index));
                        *used_ext = true;
                        continue;
                    }
                }
            }
            if extended && matches!(face, Face::Cap { .. }) && existing_floors == [None; 2] {
                if let Some(edge) = step_edge(pf, face, t, dist, band, roundoff) {
                    let before = segs.len();
                    clip_chord(pf, fi, face, edge, &mut segs, &mut edge_pts, None);
                    *used_ext |= segs.len() != before;
                    continue;
                }
            }
            let mut chord: Vec<(V3, usize)> = Vec::new();
            for e in 0..3 {
                let (da, db) = (dist[e], dist[(e + 1) % 3]);
                if (da > 0.0) != (db > 0.0) {
                    let p = cached_crossing(&mut cache, fi as u16, m, c, t.p[e], t.p[(e + 1) % 3]);
                    chord.push((p, e));
                }
            }
            if let &[first, second] = chord.as_slice() {
                *used_ext |=
                    clip_chord(pf, fi, face, [first, second], &mut segs, &mut edge_pts, snap_tol);
            }
        }

        let resolved_n = tri_n.flatten();
        if segs.is_empty() && edge_pts.iter().all(|v| v.is_empty()) {
            // No boundary reaches this triangle: it is wholly inside or wholly
            // outside the (open) solid.
            let centroid = scale(add(add(t.p[0], t.p[1]), t.p[2]), 1.0 / 3.0);
            if host_tri_inside_cutter(pf, centroid, resolved_n, &coplanar_faces, band) {
                inside.push(t.clone());
                any_cut = true;
            } else {
                out.push(t.clone());
            }
            continue;
        }

        // Conforming decomposition of T by the seam constraints.
        if !decompose_tri(
            t, pf, &faces, &segs, &edge_pts, resolved_n, &coplanar_faces, band,
            &mut out, &mut inside, &mut seams,
        ) {
            return Err(7);
        }
        any_cut = true;
    }

    if !any_cut {
        return Err(4); // nothing to remove — a silent no-op belongs to the exact path
    }

    let mut caps = reconstruct_caps(
        pf, &faces, &seams, tris, &aabbs, &coplanar_hits, band, existing_floors, used_ext,
    )?;

    if !partition_consistent(tris, &out, &inside, &aabbs) {
        return Err(8);
    }
    if !has_measurable_region(&inside, &caps) {
        return Err(4);
    }

    // The inside fragments and caps are not independently closed surfaces.
    // Their divergence sums cannot measure removal (#4627). The extended
    // cutter volumes instead bound the final audited result in the driver.
    // The driver consolidates and audits the actual result before committing.
    out.append(&mut caps);
    Ok(out)
}

/// Coordinate-magnitude f32 roundoff bound for cap alignment, capped by `band`.
#[inline]
fn cap_roundoff(pts: &[V3], cutter_mag: f64, band: f64) -> f64 {
    let mag = pts.iter().flatten().fold(cutter_mag, |m, c| m.max(c.abs()));
    (mag * crate::math::tol::F32_ULP_SCALE).min(band)
}

/// A step can end on an outer cap (#14980). The riser's two cap vertices can
/// sit on or straddle the cap plane within f32 roundoff, so strict crossings
/// either miss the edge or split it partway across. Take the riser's cap edge
/// before strict crossings whenever both near vertices lie within `roundoff`
/// and are not both strictly on the inner side.
fn step_edge(
    pf: &PrismFrame, face: Face, t: &PTri, dist: V3, band: f64, roundoff: f64,
) -> Option<[(V3, usize); 2]> {
    let sign = match face {
        Face::Cap { j: 0 } => -1.0,
        Face::Cap { j } if j == pf.profiles.len() => 1.0,
        _ => return None,
    };
    let far = dist.iter().position(|d| sign * d > band)?;
    let (i, j) = ((far + 1) % 3, (far + 2) % 3);
    let both_inner = sign * dist[i] < 0.0 && sign * dist[j] < 0.0;
    (dist[i].abs() <= roundoff && dist[j].abs() <= roundoff && !both_inner)
        .then_some([(t.p[i], far), (t.p[j], j)])
}

/// Restrict a host triangle's plane intersection to the exposed part of
/// one face. Keep edge points even when the chord contributes no segment,
/// so both triangles sharing a host edge subdivide it the same way.
fn clip_chord(
    pf: &PrismFrame,
    fi: usize,
    face: Face,
    [(q0, e0), (q1, e1)]: [(V3, usize); 2],
    segs: &mut Vec<(usize, V3, V3)>,
    edge_pts: &mut [Vec<V3>; 3],
    snap_tol: Option<f64>,
) -> bool {
    match face {
        Face::Cap { j } => {
            let a2 = pf.to2(q0);
            let b2 = pf.to2(q1);
            // T-edge subdivision membership (point-deterministic —
            // both neighbours agree).
            if cap_xor(pf, j, a2) {
                edge_pts[e0].push(q0);
            }
            if cap_xor(pf, j, b2) {
                edge_pts[e1].push(q1);
            }
            // Subdivide the 2D chord at crossings with BOTH adjacent
            // profiles' edges; keep sub-segments inside the XOR region.
            let mut ts: Vec<f64> = vec![0.0, 1.0];
            for prof in [
                (j > 0).then(|| &pf.profiles[j - 1]),
                (j < pf.profiles.len()).then(|| &pf.profiles[j]),
            ]
            .into_iter()
            .flatten()
            {
                let npr = prof.len();
                for i in 0..npr {
                    let (pa, pb) = (prof[i], prof[(i + 1) % npr]);
                    if let Some(tt) = seg_cross_param(a2, b2, pa, pb) {
                        ts.push(tt);
                    }
                }
            }
            ts.sort_by(f64::total_cmp);
            ts.dedup_by(|x, y| (*x - *y).abs() < 1.0e-12);
            for wnd in ts.windows(2) {
                let (ta, tb) = (wnd[0], wnd[1]);
                if tb - ta < 1.0e-12 {
                    continue;
                }
                let mid = [
                    a2[0] + (b2[0] - a2[0]) * (ta + tb) * 0.5,
                    a2[1] + (b2[1] - a2[1]) * (ta + tb) * 0.5,
                ];
                if cap_xor(pf, j, mid) {
                    let sa = if ta == 0.0 { q0 } else { lerp(q0, q1, ta) };
                    let sb = if tb == 1.0 { q1 } else { lerp(q0, q1, tb) };
                    segs.push((fi, sa, sb));
                }
            }
            false
        }
        Face::Strip { k, i } => {
            let prof = &pf.profiles[k];
            let npr = prof.len();
            let a = prof[i];
            let b = prof[(i + 1) % npr];
            let e2 = [b[0] - a[0], b[1] - a[1]];
            let len = (e2[0] * e2[0] + e2[1] * e2[1]).sqrt();
            let ed = [e2[0] / len, e2[1] / len];
            let (w_a, w_b) = (pf.planes[k], pf.planes[k + 1]);
            let sparam = |p: V3| -> f64 {
                let q = pf.to2(p);
                (q[0] - a[0]) * ed[0] + (q[1] - a[1]) * ed[1]
            };
            let wparam = |p: V3| dot(p, pf.d);
            let (s0, s1) = (sparam(q0), sparam(q1));
            let (mut wc0, mut wc1) = (wparam(q0), wparam(q1));
            let before = (segs.len(), edge_pts[e0].len(), edge_pts[e1].len());
            let in_range = |w: f64| (w_a..=w_b).contains(&w);
            let mut snapped = false;
            // A flush underside's chord can drift across an f64 cap plane by
            // f32 roundoff, with unequal endpoints on tilted axes (#14980).
            // Snap its strip-range parameters to the cap; no 3D point moves.
            // Only the ends of the whole prism count. At an inner step the
            // slabs on both sides share the plane, and a snap would let the
            // wider one cut a host face it only touches.
            if let Some(tol) = snap_tol {
                for (end, outer) in [(w_a, k == 0), (w_b, k + 2 == pf.planes.len())] {
                    if outer && (wc0 - end).abs() <= tol && (wc1 - end).abs() <= tol {
                        snapped = !in_range(wc0) || !in_range(wc1);
                        (wc0, wc1) = (end, end);
                        break;
                    }
                }
            }
            // Membership gate for T-edge subdivision.
            let in_strip = |s: f64, w: f64| (0.0..=len).contains(&s) && in_range(w);
            if in_strip(s0, wc0) {
                edge_pts[e0].push(q0);
            }
            if in_strip(s1, wc1) {
                edge_pts[e1].push(q1);
            }
            // τ interval on the chord where both params are in range.
            let mut t_lo = 0.0f64;
            let mut t_hi = 1.0f64;
            for (p0, p1, lo, hi) in [(s0, s1, 0.0, len), (wc0, wc1, w_a, w_b)] {
                let dp = p1 - p0;
                if dp.abs() < 1.0e-15 {
                    if p0 < lo || p0 > hi {
                        t_lo = 1.0;
                        t_hi = 0.0;
                    }
                } else {
                    let (mut ta, mut tb) = ((lo - p0) / dp, (hi - p0) / dp);
                    if ta > tb {
                        std::mem::swap(&mut ta, &mut tb);
                    }
                    t_lo = t_lo.max(ta);
                    t_hi = t_hi.min(tb);
                }
            }
            if t_hi - t_lo > 1.0e-12 {
                let sa = if t_lo == 0.0 { q0 } else { lerp(q0, q1, t_lo) };
                let sb = if t_hi == 1.0 { q1 } else { lerp(q0, q1, t_hi) };
                segs.push((fi, sa, sb));
            }
            snapped && (segs.len(), edge_pts[e0].len(), edge_pts[e1].len()) != before
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn reconstruct_caps(
    pf: &PrismFrame,
    faces: &[Face],
    seams: &[Vec<Seam>],
    tris: &[PTri],
    aabbs: &[(V3, V3)],
    coplanar_hits: &[(usize, usize)],
    band: f64,
    existing_floors: ExistingFloors,
    used_ext: &mut bool,
) -> Result<Vec<PTri>, usize> {
    // Canonical per-cap-plane breakpoints: the vertices of both adjacent
    // profiles plus every proper crossing between their ring edges. Injected
    // into the cap AND every strip bordering that plane, so the faces sharing
    // a cutter-edge line subdivide it IDENTICALLY (T-junction freedom across
    // faces — the cap knows about profile corners the strip alone does not).
    let plane_pts: Vec<Vec<V2>> = (0..pf.planes.len())
        .map(|j| cap_plane_breakpoints(pf, j))
        .collect();

    // Caps: one CDT per face, constrained by that face's seams, classified by
    // ray parity against the PRE-CUT host.
    let mut caps: Vec<PTri> = Vec::new();
    // `existing_floors` is indexed by stack END (0 = bottom cap `j = 0`,
    // 1 = top cap `j = planes.len() - 1`), never by cap-plane index: an
    // interior step cap of a multi-slab stack has no retained floor.
    let last = pf.planes.len() - 1;
    let retained = |j: usize| match j {
        0 => existing_floors[0].is_some(),
        j if j == last => existing_floors[1].is_some(),
        _ => false,
    };
    for (fi, &face) in faces.iter().enumerate() {
        if matches!(face, Face::Cap { j } if retained(j)) {
            continue;
        }
        if !build_face_cap_mode(
            pf, fi, face, &seams[fi], &plane_pts, tris, aabbs, coplanar_hits, band, used_ext,
            &mut caps,
        ) {
            return Err(7);
        }
    }
    Ok(caps)
}

#[cfg(test)]
#[path = "cut_tests.rs"]
mod tests;
