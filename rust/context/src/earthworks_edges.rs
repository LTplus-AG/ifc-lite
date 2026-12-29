// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What happens along one pad edge: the ground below it and the neighbours beside it.

use crate::earthworks_ground::{eval_tri_z, Ground};
use crate::earthworks_mesh::ParsedPad;
use crate::geom2d::cross_2d;
use crate::earthworks_work::ClipBudget;
use crate::geom2d_clip::{apart, bounds_2d, point_in_poly_xy};

type EdgePiece = (f64, f64, f64, f64);

/// Clip segment `p0 -> p1` against CCW terrain triangles, returning sorted non-overlapping
/// sub-segments `(t0, t1, z0, z1)` split at any exact `z == target_z` zero crossing.
pub(crate) fn clip_edge_to_terrain(p0: [f64; 2], p1: [f64; 2], target_z: f64, ground: &mut Ground<'_>) -> Result<Vec<EdgePiece>, String> {
    let d = [p1[0] - p0[0], p1[1] - p0[1]];
    let (seg_min_x, seg_max_x) = (p0[0].min(p1[0]), p0[0].max(p1[0]));
    let (seg_min_y, seg_max_y) = (p0[1].min(p1[1]), p0[1].max(p1[1]));
    let mut raw = Vec::<(f64, f64, f64, f64)>::new();

    for t in ground.along(p0, p1)? {
        if t[0][0].max(t[1][0]).max(t[2][0]) < seg_min_x - 1e-7
            || t[0][0].min(t[1][0]).min(t[2][0]) > seg_max_x + 1e-7
            || t[0][1].max(t[1][1]).max(t[2][1]) < seg_min_y - 1e-7
            || t[0][1].min(t[1][1]).min(t[2][1]) > seg_max_y + 1e-7
        {
            continue;
        }
        let edges = [
            ([t[0][0], t[0][1]], [t[1][0], t[1][1]]),
            ([t[1][0], t[1][1]], [t[2][0], t[2][1]]),
            ([t[2][0], t[2][1]], [t[0][0], t[0][1]]),
        ];
        let (mut tmin, mut tmax, mut ok) = (0.0f64, 1.0f64, true);
        for (u, v) in edges {
            let f0 = cross_2d(u, v, p0);
            let df = (v[0] - u[0]) * d[1] - (v[1] - u[1]) * d[0];
            if df.abs() < 1e-14 {
                if f0 < -1e-9 { ok = false; break; }
            } else if df > 0.0 {
                tmin = tmin.max(-f0 / df);
            } else {
                tmax = tmax.min(-f0 / df);
            }
            if tmin >= tmax - 1e-9 { ok = false; break; }
        }
        if !ok { continue; }
        let s0 = [p0[0] + d[0] * tmin, p0[1] + d[1] * tmin];
        let s1 = [p0[0] + d[0] * tmax, p0[1] + d[1] * tmax];
        if let (Some(z0), Some(z1)) = (eval_tri_z(t, s0), eval_tri_z(t, s1)) {
            raw.push((tmin, tmax, z0, z1));
        }
    }

    raw.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));
    let mut out = Vec::with_capacity(raw.len() + 2);
    let mut cursor = 0.0f64;
    for (t0, t1, z0, z1) in raw {
        if t1 <= cursor + 1e-9 { continue; }
        let (a_t, a_z) = if t0 < cursor {
            (cursor, z0 + (z1 - z0) * ((cursor - t0) / (t1 - t0)))
        } else {
            (t0, z0)
        };
        cursor = t1;
        let (dz0, dz1) = (a_z - target_z, z1 - target_z);
        if (dz0 < -1e-9 && dz1 > 1e-9) || (dz0 > 1e-9 && dz1 < -1e-9) {
            let tm = a_t + (t1 - a_t) * (-dz0 / (dz1 - dz0)).clamp(0.0, 1.0);
            if tm > a_t + 1e-9 { out.push((a_t, tm, a_z, target_z)); }
            if t1 > tm + 1e-9 { out.push((tm, t1, target_z, z1)); }
        } else {
            out.push((a_t, t1, a_z, z1));
        }
    }
    Ok(out)
}

/// How far beside a segment to look for the inside of a pad, in metres.
const ASIDE: f64 = 1e-6;

/// Whether segment `a -> b` runs through the inside of a pad. Running along its
/// outline does not count.
pub(crate) fn enters_pad(a: [f64; 2], b: [f64; 2], pad: &ParsedPad, budget: &mut ClipBudget) -> Result<bool, String> {
    let d = [b[0] - a[0], b[1] - a[1]];
    let length = d[0].hypot(d[1]);
    budget.charge(1, 1)?;
    if length < 1e-6 || apart(bounds_2d([a, b]), pad.bounds) { return Ok(false); }
    let ring = &pad.closed_ccw;
    budget.charge(ring.len() - 1, 1)?;
    let mut cuts = vec![0.0, 1.0];
    for edge in ring.windows(2) {
        let (from, to) = (cross_2d(a, b, edge[0]), cross_2d(a, b, edge[1]));
        // Only a corner on the segment's line can change what lies beside it.
        for (p, off) in [(edge[0], from), (edge[1], to)] {
            if off.abs() > 10.0 * ASIDE * length { continue; }
            cuts.push(((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (length * length));
        }
        if (from > 0.0) != (to > 0.0) {
            let t = from / (from - to);
            let p = [edge[0][0] + (edge[1][0] - edge[0][0]) * t, edge[0][1] + (edge[1][1] - edge[0][1]) * t];
            cuts.push(((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (length * length));
        }
    }
    cuts.retain(|t| (0.0..=1.0).contains(t));
    cuts.sort_by(f64::total_cmp);
    let aside = [-d[1] / length * ASIDE, d[0] / length * ASIDE];
    for w in cuts.windows(2).filter(|w| (w[1] - w[0]) * length > 1e-6) {
        budget.charge(ring.len() - 1, 2)?;
        let t = (w[0] + w[1]) / 2.0;
        let p = [a[0] + d[0] * t, a[1] + d[1] * t];
        if point_in_poly_xy([p[0] + aside[0], p[1] + aside[1]], ring)
            && point_in_poly_xy([p[0] - aside[0], p[1] - aside[1]], ring) { return Ok(true); }
    }
    Ok(false)
}

/// The parts of pad edge `p_a -> p_b` that no pad of `rings` lies beside, the edge's
/// own pad included: it does along the cut that joins a courtyard to the outline.
pub(crate) fn exterior_parts<'a>(
    p_a: [f64; 2],
    p_b: [f64; 2],
    rings: impl IntoIterator<Item = &'a [[f64; 2]]>,
) -> Vec<(f64, f64)> {
    let (dx, dy) = (p_b[0] - p_a[0], p_b[1] - p_a[1]);
    let len = dx.hypot(dy);
    if len <= 1e-12 { return Vec::new(); }
    let (ux, uy) = (dx / len, dy / len);
    let mut shared = Vec::<(f64, f64)>::new();
    for ring in rings {
        for edge in ring.windows(2) {
            let (c, d) = (edge[0], edge[1]);
            let (cdx, cdy) = (d[0] - c[0], d[1] - c[1]);
            let cd_len = cdx.hypot(cdy);
            if cd_len <= 1e-12 || (cdx * ux + cdy * uy) / cd_len >= -1.0 + 1e-6 { continue; }
            let perp_c = ((c[0] - p_a[0]) * uy - (c[1] - p_a[1]) * ux).abs();
            let perp_d = ((d[0] - p_a[0]) * uy - (d[1] - p_a[1]) * ux).abs();
            if perp_c >= 1e-7 || perp_d >= 1e-7 { continue; }
            let tc = ((c[0] - p_a[0]) * ux + (c[1] - p_a[1]) * uy) / len;
            let td = ((d[0] - p_a[0]) * ux + (d[1] - p_a[1]) * uy) / len;
            let (u0, u1) = (tc.min(td).max(0.0), tc.max(td).min(1.0));
            if u1 - u0 > 1e-9 { shared.push((u0, u1)); }
        }
    }
    shared.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));
    let mut exterior = Vec::<(f64, f64)>::new();
    let mut cursor = 0.0f64;
    for (u0, u1) in shared {
        if u0 > cursor + 1e-9 { exterior.push((cursor, u0)); }
        cursor = cursor.max(u1);
    }
    if 1.0 > cursor + 1e-9 { exterior.push((cursor, 1.0)); }
    exterior
}
