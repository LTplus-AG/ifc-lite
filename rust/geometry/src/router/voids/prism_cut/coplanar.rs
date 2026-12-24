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
    point_inside, ring_contains_ring, ring_is_simple, tri_touches_slab_footprint,
};
use super::frame::PrismFrame;
use super::kit::{add, cross, dot, normalize, scale, sub, V2, V3};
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
        && t.p.iter().all(|&p| (dot(p, m) - c).abs() <= band)
}

/// Classify a host triangle (or decomposed sub-triangle) against `pf`.
/// When `coplanar_face_n` is `Some(n)`, the triangle lies on a cutter face
/// plane; shifting strictly inward along `-n` removes same-normal coplanar
/// faces and retains opposite-normal grazing faces deterministically.
#[inline]
pub(super) fn host_tri_inside_cutter(
    pf: &PrismFrame,
    centroid: V3,
    coplanar_face_n: Option<V3>,
    band: f64,
) -> bool {
    match coplanar_face_n {
        Some(n) => pf.contains(sub(centroid, scale(n, 2.0 * band))),
        None => pf.contains(centroid),
    }
}

/// Host triangles coplanar with one cutter face plane.
pub(super) struct CoplanarHost<'a> {
    tris: Vec<(&'a PTri, V3)>,
    band: f64,
}

impl<'a> CoplanarHost<'a> {
    pub(super) fn for_plane(host: &'a [PTri], m: V3, c: f64, band: f64) -> Self {
        let tris = host
            .iter()
            .filter_map(|t| {
                let n = tri_unit_normal(t)?;
                tri_coplanar_with_plane(t, n, m, c, band).then_some((t, n))
            })
            .collect();
        Self { tris, band }
    }

    /// True iff `c3` projects inside (or within `band` of) a coplanar host
    /// triangle.
    fn covers(&self, c3: V3) -> bool {
        self.tris.iter().any(|&(t, n)| point_on_tri(c3, t, n, self.band))
    }

    /// Host-parity classification for a cap point `c3` with reveal normal
    /// `desired`. Off any coplanar host face this is the standard parity test;
    /// on a coplanar host face a true interior reveal must have host material
    /// on BOTH sides of the plane (rejecting both same-normal flush faces and
    /// opposite-normal grazing faces while keeping internal multi-shell walls).
    pub(super) fn cap_point_inside(
        &self,
        c3: V3,
        desired: V3,
        host: &[PTri],
        aabbs: &[(V3, V3)],
    ) -> bool {
        if !self.tris.is_empty() && self.covers(c3) {
            let shift = scale(desired, 2.0 * self.band);
            return point_inside(host, aabbs, add(c3, shift))
                && point_inside(host, aabbs, sub(c3, shift));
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

/// Extend interior step caps of a multi-slab prism into provably empty space
/// when one adjacent slab's profile strictly contains the other's (e.g. a
/// lintel-flanged window whose step plane sits flush on a rotated wall face).
pub(super) fn extend_interior_step_caps(
    pf: &mut PrismFrame,
    tris: &[PTri],
    aabbs: &[(V3, V3)],
    band: f64,
    pad: f64,
) {
    if pf.planes.len() < 3 {
        return;
    }
    let contain_eps = 1.0e-6 * (1.0 + pf.corner_mag());
    for j in 1..pf.planes.len() - 1 {
        let lo_in_hi = ring_contains_ring(&pf.profiles[j], &pf.profiles[j - 1], contain_eps);
        let hi_in_lo = ring_contains_ring(&pf.profiles[j - 1], &pf.profiles[j], contain_eps);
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
            }
        }
    }
}

/// Swept trapezoid `[na_band, nb_band, nb, na]` and interior probe for an
/// acute-angle profile edge extension (`0.01 <= min_sin < 0.1`), checking the
/// full corner-slide footprint rather than just the orthogonal strip.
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
