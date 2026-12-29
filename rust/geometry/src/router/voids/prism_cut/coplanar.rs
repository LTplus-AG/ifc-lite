// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Coplanar host/cutter face resolution and interior step-cap extension.

use std::cell::Cell;

use super::super::flush::flush_band_at;
use super::extension::{
    point_in_or_on, point_inside, point_on_ring_boundary, ring_is_simple,
    tri_touches_slab_footprint,
};
use super::frame::{Face, PrismFrame};
use super::kit::{add, cross, dot, normalize, scale, sub, V2, V3};
use super::plane2::{pip, seg_cross_param};
use super::ptri::PTri;

/// Parallel-normal cosine threshold for coplanar host/cutter face detection.
pub(super) const COPLANAR_NORMAL_COS: f64 = 0.9999;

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

/// Classify a host triangle (or decomposed sub-triangle) against `pf`.
/// Fast-paths when `coplanar_faces` is empty; only when `centroid` lies on the
/// bounded domain of a coplanar cutter face do we shift strictly inward along `-n`.
#[inline]
pub(super) fn host_tri_inside_cutter(
    pf: &PrismFrame,
    centroid: V3,
    tri_n: Option<V3>,
    coplanar_faces: &[Face],
    band: f64,
) -> bool {
    if coplanar_faces.is_empty() {
        return pf.contains(centroid);
    }
    host_tri_inside_coplanar(pf, centroid, tri_n, coplanar_faces, band)
}

#[inline(never)]
fn host_tri_inside_coplanar(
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

/// Host triangles coplanar with one cutter face plane (borrowed from the
/// flat `(face_idx, tri_idx)` list recorded during `cut_prism_mode`).
pub(super) struct CoplanarHost<'a> {
    fi: usize,
    hits: &'a [(usize, usize)],
    band: f64,
    changed: Cell<bool>,
}

impl<'a> CoplanarHost<'a> {
    pub(super) fn new(fi: usize, hits: &'a [(usize, usize)], band: f64) -> Self {
        let hits = if hits.iter().any(|&(f, _)| f == fi) { hits } else { &[] };
        Self { fi, hits, band, changed: Cell::new(false) }
    }

    pub(super) fn changed_decision(&self) -> bool {
        self.changed.get()
    }

    /// Host-parity classification for a cap point `c3` with reveal normal
    /// `desired`. Fast-paths when no host triangle is coplanar with this face.
    #[inline]
    pub(super) fn cap_point_inside(
        &self,
        c3: V3,
        desired: V3,
        host: &[PTri],
        aabbs: &[(V3, V3)],
    ) -> bool {
        let plain = point_inside(host, aabbs, c3);
        if self.hits.is_empty() {
            return plain;
        }
        self.cap_point_inside_coplanar(c3, desired, host, aabbs, plain)
    }

    #[inline(never)]
    fn cap_point_inside_coplanar(
        &self,
        c3: V3,
        desired: V3,
        host: &[PTri],
        aabbs: &[(V3, V3)],
        plain: bool,
    ) -> bool {
        let mut any_coplanar = false;
        let mut retained_same = false;
        for &(f, ti) in self.hits {
            if f != self.fi {
                continue;
            }
            let Some(n) = tri_unit_normal(&host[ti]) else {
                continue;
            };
            if point_on_tri(c3, &host[ti], n, self.band) {
                any_coplanar = true;
                if dot(n, desired) > COPLANAR_NORMAL_COS {
                    retained_same = true;
                    break;
                }
            }
        }
        if !any_coplanar {
            return plain;
        }
        let resolved = if retained_same {
            false
        } else {
            let shift = scale(desired, 2.0 * self.band);
            point_inside(host, aabbs, add(c3, shift))
                && point_inside(host, aabbs, sub(c3, shift))
        };
        if resolved != plain {
            self.changed.set(true);
        }
        resolved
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

/// Full polygon containment `inner ⊆ outer` (sound for non-convex rings):
/// checks every vertex of `inner`, every sub-segment of every edge of `inner`
/// split at crossings/contacts with `outer`, and verifies no vertex or edge
/// midpoint of `outer` enters the strict interior of `inner`.
#[inline(never)]
fn polygon_contains_polygon(outer: &[V2], inner: &[V2], eps: f64) -> bool {
    let ni = inner.len();
    let no = outer.len();
    if ni < 3 || no < 3 || !inner.iter().all(|&p| point_in_or_on(p, outer, eps)) {
        return false;
    }
    let mut ts: Vec<f64> = Vec::new();
    for i in 0..ni {
        let a = inner[i];
        let b = inner[(i + 1) % ni];
        let ab = [b[0] - a[0], b[1] - a[1]];
        let len2 = ab[0] * ab[0] + ab[1] * ab[1];
        ts.clear();
        ts.push(0.0);
        ts.push(1.0);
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
        for w in ts.windows(2) {
            if w[1] - w[0] < 1.0e-12 {
                continue;
            }
            let tm = (w[0] + w[1]) * 0.5;
            let mid = [a[0] + ab[0] * tm, a[1] + ab[1] * tm];
            if !point_in_or_on(mid, outer, eps) {
                return false;
            }
        }
    }
    let strictly_in = |q: V2| pip(q, inner) && !point_on_ring_boundary(q, inner, eps);
    for j in 0..no {
        let c = outer[j];
        let d = outer[(j + 1) % no];
        if strictly_in(c) || strictly_in([(c[0] + d[0]) * 0.5, (c[1] + d[1]) * 0.5]) {
            return false;
        }
    }
    true
}

/// Extend interior step caps of a multi-slab prism into provably empty space
/// when one adjacent slab's profile strictly contains the other's (e.g. a
/// lintel-flanged window whose step plane sits flush on a rotated wall face).
#[inline(never)]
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
        let (gap, sign, prof_idx) = if lo_in_hi {
            (pf.planes[j] - pf.planes[j - 1], -1.0, j)
        } else {
            (pf.planes[j + 1] - pf.planes[j], 1.0, j - 1)
        };
        let step = (gap * 0.25).min(0.5);
        if step <= band * 2.0 {
            continue;
        }
        let (p0, p1) = (pf.planes[j] + sign * band, pf.planes[j] + sign * step);
        let (slab_lo, slab_hi) = (p0.min(p1), p0.max(p1));
        if tris
            .iter()
            .any(|t| tri_touches_slab_footprint(t, pf, &pf.profiles[prof_idx], slab_lo, slab_hi, pad))
        {
            continue;
        }
        let interior = pf.slab_interior[prof_idx];
        let probe = pf.lift(interior[0], interior[1], (slab_lo + slab_hi) * 0.5);
        if !point_inside(tris, aabbs, probe) {
            pf.planes[j] += sign * step;
            moved = true;
        }
    }
    moved
}

/// Intersect the edge line `(a + n2 * off, ed)` with neighbour line `(p0, dir0)`.
#[inline(never)]
pub(super) fn offset_line_isect(
    a: V2,
    ed: V2,
    n2: V2,
    off: f64,
    p0: V2,
    dir0: V2,
) -> Option<V2> {
    let line_pt = [a[0] + n2[0] * off, a[1] + n2[1] * off];
    let den = ed[0] * dir0[1] - ed[1] * dir0[0];
    if den.abs() < 1.0e-12 {
        return None;
    }
    let dx = [p0[0] - line_pt[0], p0[1] - line_pt[1]];
    let t = (dx[0] * dir0[1] - dx[1] * dir0[0]) / den;
    Some([line_pt[0] + ed[0] * t, line_pt[1] + ed[1] * t])
}

/// Swept trapezoid `[na_band, nb_band, nb, na]` and interior probe for an
/// acute-angle profile edge extension (`0.01 <= min_sin < 0.1`), checking the
/// full corner-slide footprint starting at the flush band (`flush_band_at`).
#[inline(never)]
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
    let u_prev = [d_prev[0] / lp, d_prev[1] / lp];
    let u_next = [d_next[0] / ln, d_next[1] / ln];
    let na_band = offset_line_isect(a, ed, n2, band, ap, u_prev)?;
    let nb_band = offset_line_isect(a, ed, n2, band, b, u_next)?;
    let na = offset_line_isect(a, ed, n2, delta, ap, u_prev)?;
    let nb = offset_line_isect(a, ed, n2, delta, b, u_next)?;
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
