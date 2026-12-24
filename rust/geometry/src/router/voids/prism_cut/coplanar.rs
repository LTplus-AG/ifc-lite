// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Coplanar host/cutter face resolution and interior step-cap extension.
//!
//! When a cutter face lies coplanar with a host face on a rotated or sloped
//! surface, f32/f64 rounding can place the host triangle just outside the
//! cutter while the cutter cap centroid tests inside the host, emitting a
//! zero-volume back-to-back fin with open T-junctions along its border.
//! Resolving coplanar faces consistently removes same-normal host faces,
//! keeps opposite-normal grazing host faces, and suppresses exterior coplanar
//! reveal caps while preserving genuine interior interfaces.

use super::super::flush::flush_band_at;
use super::extension::{
    point_in_or_on, point_inside, ring_is_simple, tri_touches_slab_footprint,
};
use super::frame::{Face, PrismFrame};
use super::kit::{add, cross, dot, normalize, scale, sub, V2, V3};
use super::plane2::{pip, seg_cross_param};
use super::ptri::PTri;

/// Parallel-normal cosine threshold for coplanar host/cutter face detection.
const COPLANAR_NORMAL_COS: f64 = 0.9999;

/// Distance band within which a host face and a cutter face are coplanar.
#[inline]
pub(super) fn coplanar_band(pf: &PrismFrame) -> f64 {
    flush_band_at(pf.corner_mag())
}

/// Unit geometric normal of a host triangle, or `None` when degenerate.
#[inline]
pub(super) fn tri_unit_normal(t: &PTri) -> Option<V3> {
    normalize(cross(sub(t.p[1], t.p[0]), sub(t.p[2], t.p[0])))
}

/// Whether `t` (with unit normal `tri_n`) lies coplanar with `{x : m·x = c}`
/// within `band`.
#[inline]
pub(super) fn tri_coplanar_with_plane(t: &PTri, tri_n: V3, m: V3, c: f64, band: f64) -> bool {
    dot(tri_n, m).abs() > COPLANAR_NORMAL_COS
        && (dot(t.p[0], m) - c).abs() <= band
        && (dot(t.p[1], m) - c).abs() <= band
        && (dot(t.p[2], m) - c).abs() <= band
}

/// Classify a host triangle (or decomposed sub-triangle) against `pf`.
/// Only when `centroid` lies on the bounded domain of a coplanar cutter face
/// (not merely its infinite plane) do we shift strictly inward along `-n` to
/// remove same-normal coplanar faces and retain opposite-normal grazing faces.
#[inline]
pub(super) fn host_tri_inside_cutter(
    pf: &PrismFrame,
    centroid: V3,
    tri_n: Option<V3>,
    coplanar_faces: &[Face],
    band: f64,
) -> bool {
    if let Some(n) = tri_n {
        if coplanar_faces
            .iter()
            .any(|&face| point_on_bounded_face(pf, face, centroid, band))
        {
            return pf.contains(sub(centroid, scale(n, 2.0 * band)));
        }
    }
    pf.contains(centroid)
}

/// True iff `p` lies within `band` of the bounded 2D domain of `face` (so
/// points on the infinite extension of a face plane beyond its outline never
/// trigger an inward shift across another nearby boundary).
fn point_on_bounded_face(pf: &PrismFrame, face: Face, p: V3, band: f64) -> bool {
    match face {
        Face::Cap { j } => {
            if (dot(p, pf.d) - pf.planes[j]).abs() > band {
                return false;
            }
            let q = pf.to2(p);
            (j > 0 && point_in_or_on(q, &pf.profiles[j - 1], band))
                || (j < pf.profiles.len() && point_in_or_on(q, &pf.profiles[j], band))
        }
        Face::Strip { k, i } => {
            let w = dot(p, pf.d);
            if w < pf.planes[k] - band || w > pf.planes[k + 1] + band {
                return false;
            }
            let prof = &pf.profiles[k];
            let a = prof[i];
            let b = prof[(i + 1) % prof.len()];
            let e2 = [b[0] - a[0], b[1] - a[1]];
            let len = (e2[0] * e2[0] + e2[1] * e2[1]).sqrt();
            if len < 1.0e-9 {
                return false;
            }
            let q = pf.to2(p);
            let s = ((q[0] - a[0]) * e2[0] + (q[1] - a[1]) * e2[1]) / len;
            s >= -band && s <= len + band
        }
    }
}

/// Host triangles coplanar with one cutter face plane.
pub(super) struct CoplanarHost<'a> {
    tris: Vec<(&'a PTri, V3)>,
    band: f64,
}

impl<'a> CoplanarHost<'a> {
    pub(super) fn empty(band: f64) -> Self {
        Self { tris: Vec::new(), band }
    }

    pub(super) fn for_plane(
        host: &'a [PTri],
        host_normals: &[Option<V3>],
        m: V3,
        c: f64,
        band: f64,
    ) -> Self {
        let tris = host
            .iter()
            .zip(host_normals)
            .filter_map(|(t, &n)| {
                let n = n?;
                tri_coplanar_with_plane(t, n, m, c, band).then_some((t, n))
            })
            .collect();
        Self { tris, band }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.tris.is_empty()
    }

    /// Host-parity classification for a cap point `c3` with reveal normal
    /// `desired`. Off any coplanar host face this is the standard parity test.
    /// On a coplanar host triangle whose normal already matches `desired`
    /// (e.g. a kept grazing face or an adjacent layer's core face), suppress
    /// the reveal cap so the face is never doubled. On a same-normal flush
    /// face (`dot(n, desired) < 0`), emit a cap only when solid host material
    /// exists on both sides of the plane.
    pub(super) fn cap_point_inside(
        &self,
        c3: V3,
        desired: V3,
        host: &[PTri],
        aabbs: &[(V3, V3)],
    ) -> bool {
        if !self.tris.is_empty() {
            let mut covered = false;
            for &(t, n) in &self.tris {
                if point_on_tri(c3, t, n, self.band) {
                    if dot(n, desired) > 0.0 {
                        return false;
                    }
                    covered = true;
                }
            }
            if covered {
                let shift = scale(desired, 2.0 * self.band);
                return point_inside(host, aabbs, add(c3, shift))
                    && point_inside(host, aabbs, sub(c3, shift));
            }
        }
        point_inside(host, aabbs, c3)
    }
}

/// Whether `p` projects inside triangle `t` (unit normal `n`) with `band`
/// boundary slack.
fn point_on_tri(p: V3, t: &PTri, n: V3, band: f64) -> bool {
    for e in 0..3 {
        let a = t.p[e];
        let b = t.p[(e + 1) % 3];
        let Some(inward) = normalize(cross(n, sub(b, a))) else {
            return false;
        };
        if dot(sub(p, a), inward) < -band {
            return false;
        }
    }
    true
}

/// Whether `p` lies within `eps` of any edge of `poly`.
fn point_on_ring_boundary(p: V2, poly: &[V2], eps: f64) -> bool {
    let n = poly.len();
    let eps2 = eps * eps;
    for i in 0..n {
        let a = poly[i];
        let b = poly[(i + 1) % n];
        let ab = [b[0] - a[0], b[1] - a[1]];
        let ap = [p[0] - a[0], p[1] - a[1]];
        let len2 = ab[0] * ab[0] + ab[1] * ab[1];
        if len2 < 1.0e-20 {
            if ap[0] * ap[0] + ap[1] * ap[1] <= eps2 {
                return true;
            }
            continue;
        }
        let t = ((ap[0] * ab[0] + ap[1] * ab[1]) / len2).clamp(0.0, 1.0);
        let dx = p[0] - (a[0] + ab[0] * t);
        let dy = p[1] - (a[1] + ab[1] * t);
        if dx * dx + dy * dy <= eps2 {
            return true;
        }
    }
    false
}

/// Full polygon containment `inner ⊆ outer` (sound for non-convex rings):
/// checks every vertex of `inner`, every sub-segment of every edge of `inner`
/// split at crossings/contacts with `outer`, and verifies no vertex or edge
/// midpoint of `outer` enters the strict interior of `inner`.
fn polygon_contains_polygon(outer: &[V2], inner: &[V2], eps: f64) -> bool {
    let ni = inner.len();
    let no = outer.len();
    if ni < 3 || no < 3 {
        return false;
    }
    if !inner.iter().all(|&p| point_in_or_on(p, outer, eps)) {
        return false;
    }
    // Every edge of `inner` must stay inside-or-on `outer` along its whole span.
    for i in 0..ni {
        let a = inner[i];
        let b = inner[(i + 1) % ni];
        let ab = [b[0] - a[0], b[1] - a[1]];
        let len2 = ab[0] * ab[0] + ab[1] * ab[1];
        let mut ts: Vec<f64> = vec![0.0, 1.0];
        for j in 0..no {
            let c = outer[j];
            let d = outer[(j + 1) % no];
            if let Some(t) = seg_cross_param(a, b, c, d) {
                ts.push(t.clamp(0.0, 1.0));
            }
            if len2 >= 1.0e-20 {
                let ac = [c[0] - a[0], c[1] - a[1]];
                let t = (ac[0] * ab[0] + ac[1] * ab[1]) / len2;
                if t > 0.0 && t < 1.0 {
                    let dx = c[0] - (a[0] + ab[0] * t);
                    let dy = c[1] - (a[1] + ab[1] * t);
                    if dx * dx + dy * dy <= eps * eps {
                        ts.push(t);
                    }
                }
            }
        }
        ts.sort_by(f64::total_cmp);
        ts.dedup_by(|x, y| (*x - *y).abs() < 1.0e-12);
        for w in ts.windows(2) {
            let tm = (w[0] + w[1]) * 0.5;
            let mid = [a[0] + ab[0] * tm, a[1] + ab[1] * tm];
            if !point_in_or_on(mid, outer, eps) {
                return false;
            }
        }
    }
    // No vertex or edge midpoint of `outer` may poke strictly inside `inner`.
    for j in 0..no {
        let c = outer[j];
        let d = outer[(j + 1) % no];
        if pip(c, inner) && !point_on_ring_boundary(c, inner, eps) {
            return false;
        }
        let mid = [(c[0] + d[0]) * 0.5, (c[1] + d[1]) * 0.5];
        if pip(mid, inner) && !point_on_ring_boundary(mid, inner, eps) {
            return false;
        }
    }
    true
}

/// Extend interior step caps of a multi-slab prism into provably empty space
/// when one adjacent slab's profile strictly contains the other's (e.g. a
/// lintel-flanged window whose step plane sits flush on a rotated wall face).
pub(super) fn extend_interior_step_caps(
    pf: &mut PrismFrame,
    tris: &[PTri],
    aabbs: &[(V3, V3)],
    band: f64,
    pad: f64,
) -> bool {
    if pf.planes.len() < 3 {
        return false;
    }
    let mut moved = false;
    let contain_eps = 1.0e-6 * (1.0 + pf.corner_mag());
    for j in 1..pf.planes.len() - 1 {
        let lo_in_hi = polygon_contains_polygon(&pf.profiles[j], &pf.profiles[j - 1], contain_eps);
        let hi_in_lo = polygon_contains_polygon(&pf.profiles[j - 1], &pf.profiles[j], contain_eps);
        if lo_in_hi == hi_in_lo {
            continue;
        }
        if lo_in_hi {
            let gap = pf.planes[j] - pf.planes[j - 1];
            let step = (gap * 0.25).min(0.5);
            if step <= band * 2.0 {
                continue;
            }
            let (slab_lo, slab_hi) = (pf.planes[j] - step, pf.planes[j] - band);
            let prof = &pf.profiles[j];
            if tris
                .iter()
                .any(|t| tri_touches_slab_footprint(t, pf, prof, slab_lo, slab_hi, pad))
            {
                continue;
            }
            let interior = pf.slab_interior[j];
            let probe = pf.lift(interior[0], interior[1], (slab_lo + slab_hi) * 0.5);
            if !point_inside(tris, aabbs, probe) {
                pf.planes[j] -= step;
                moved = true;
            }
        } else {
            let gap = pf.planes[j + 1] - pf.planes[j];
            let step = (gap * 0.25).min(0.5);
            if step <= band * 2.0 {
                continue;
            }
            let (slab_lo, slab_hi) = (pf.planes[j] + band, pf.planes[j] + step);
            let prof = &pf.profiles[j - 1];
            if tris
                .iter()
                .any(|t| tri_touches_slab_footprint(t, pf, prof, slab_lo, slab_hi, pad))
            {
                continue;
            }
            let interior = pf.slab_interior[j - 1];
            let probe = pf.lift(interior[0], interior[1], (slab_lo + slab_hi) * 0.5);
            if !point_inside(tris, aabbs, probe) {
                pf.planes[j] += step;
                moved = true;
            }
        }
    }
    moved
}

/// Swept trapezoid `[na_band, nb_band, nb, na]` and interior probe for an
/// acute-angle profile edge extension (`0.01 <= min_sin < 0.1`), checking the
/// full corner-slide footprint starting at the flush band (`flush_band_at`).
#[allow(clippy::too_many_arguments)]
pub(super) fn shallow_edge_sweep(
    a: V2,
    b: V2,
    ed: V2,
    n2: V2,
    ap: V2,
    d_prev: V2,
    lp: f64,
    d_next: V2,
    ln: f64,
    band: f64,
    delta: f64,
) -> Option<([V2; 4], V2, V2, V2)> {
    let isect = |off: f64, p0: V2, dir0: V2| -> Option<V2> {
        let line_pt = [a[0] + n2[0] * off, a[1] + n2[1] * off];
        let den = ed[0] * dir0[1] - ed[1] * dir0[0];
        if den.abs() < 1.0e-12 {
            return None;
        }
        let dx = [p0[0] - line_pt[0], p0[1] - line_pt[1]];
        let t = (dx[0] * dir0[1] - dx[1] * dir0[0]) / den;
        Some([line_pt[0] + ed[0] * t, line_pt[1] + ed[1] * t])
    };
    let u_prev = [d_prev[0] / lp, d_prev[1] / lp];
    let u_next = [d_next[0] / ln, d_next[1] / ln];
    let na_band = isect(band, ap, u_prev)?;
    let nb_band = isect(band, b, u_next)?;
    let na = isect(delta, ap, u_prev)?;
    let nb = isect(delta, b, u_next)?;
    let quad = [na_band, nb_band, nb, na];
    if !ring_is_simple(&quad) {
        return None;
    }
    let probe = [
        (na_band[0] + nb_band[0] + nb[0] + na[0]) * 0.25,
        (na_band[1] + nb_band[1] + nb[1] + na[1]) * 0.25,
    ];
    Some((quad, probe, na, nb))
}
