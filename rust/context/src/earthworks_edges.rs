// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What happens along one pad edge: the ground below it, the neighbours beside
//! it, and where a batter from it reaches the ground.

use crate::earthworks_mesh::{ParsedPad, Tri3};
use crate::geom2d::{cross_2d, point_in_poly_xy};

pub(crate) fn eval_tri_z(t: &Tri3, p: [f64; 2]) -> Option<f64> {
    let (a, b, c) = ([t[0][0], t[0][1]], [t[1][0], t[1][1]], [t[2][0], t[2][1]]);
    let denom = cross_2d(a, b, c);
    if denom.abs() < 1e-12 { return None; }
    let w0 = cross_2d(b, c, p) / denom;
    let w1 = cross_2d(c, a, p) / denom;
    Some(w0 * t[0][2] + w1 * t[1][2] + (1.0 - w0 - w1) * t[2][2])
}

/// Clip segment `p0 -> p1` against CCW terrain triangles, returning sorted non-overlapping
/// sub-segments `(t0, t1, z0, z1)` split at any exact `z == target_z` zero crossing.
pub(crate) fn clip_edge_to_terrain(p0: [f64; 2], p1: [f64; 2], target_z: f64, terrain: &[Tri3]) -> Vec<(f64, f64, f64, f64)> {
    let d = [p1[0] - p0[0], p1[1] - p0[1]];
    let (seg_min_x, seg_max_x) = (p0[0].min(p1[0]), p0[0].max(p1[0]));
    let (seg_min_y, seg_max_y) = (p0[1].min(p1[1]), p0[1].max(p1[1]));
    let mut raw = Vec::<(f64, f64, f64, f64)>::new();

    for t in terrain {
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
    out
}

/// Whether segment `a -> b` runs through the inside of a closed ring. Running
/// along its outline does not count.
fn enters_poly_xy(a: [f64; 2], b: [f64; 2], ring: &[[f64; 2]]) -> bool {
    let d = [b[0] - a[0], b[1] - a[1]];
    let length = d[0].hypot(d[1]);
    if length < 1e-6 { return false; }
    let mut cuts = vec![0.0, 1.0];
    for edge in ring.windows(2) {
        let (from, to) = (cross_2d(a, b, edge[0]), cross_2d(a, b, edge[1]));
        for p in edge {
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
    let aside = [-d[1] / length * 1e-6, d[0] / length * 1e-6];
    cuts.windows(2).filter(|w| (w[1] - w[0]) * length > 1e-6).any(|w| {
        let t = (w[0] + w[1]) / 2.0;
        let p = [a[0] + d[0] * t, a[1] + d[1] * t];
        point_in_poly_xy([p[0] + aside[0], p[1] + aside[1]], ring)
            && point_in_poly_xy([p[0] - aside[0], p[1] - aside[1]], ring)
    })
}

/// Where the batter from edge point `s` first meets the ground, at `1V : ratio H`
/// along `out_n`, and how far out that is. `None` where that slope never meets the
/// terrain, or only beyond another pad. The batter lies beside the line from `s`,
/// towards `along` and, if `both_sides`, also the other way.
#[allow(clippy::too_many_arguments)]
pub(crate) fn batter_toe(
    s: [f64; 2], z_at_s: f64, out_n: [f64; 2], ratio: f64, target_z: f64, pads: &[ParsedPad], terrain: &[Tri3],
    along: [f64; 2], both_sides: bool,
) -> Option<([f64; 3], f64)> {
    // Positive below the ground for a cut, and above it for a fill.
    let side = (z_at_s - target_z).signum();
    let depth = |z: f64| side * (z - target_z);
    if depth(z_at_s) * ratio < 1e-6 { return None; }
    // The deepest ground limits how far out the batter can still be buried.
    let reach = ratio * terrain.iter().flatten().map(|p| depth(p[2])).fold(0.0, f64::max) + 1.0;
    let end = [s[0] + out_n[0] * reach, s[1] + out_n[1] * reach];
    let mut reached = 0.0;
    for (t0, t1, z0, z1) in clip_edge_to_terrain(s, end, target_z, terrain) {
        // The batter would leave the terrain before it meets the ground.
        if (t0 - reached) * reach > 1e-6 { return None; }
        reached = t1;
        // How far the batter still runs below the ground, linear on one triangle.
        let (h0, h1) = (ratio * depth(z0) - t0 * reach, ratio * depth(z1) - t1 * reach);
        if h1 > 0.0 { continue; }
        let t = if h0 > 0.0 { t0 + (t1 - t0) * h0 / (h0 - h1) } else { t0 };
        let width = t * reach;
        let toe = [s[0] + out_n[0] * width, s[1] + out_n[1] * width];
        // Beside the line, because a pad that starts right at it is in the way too.
        let blocked = |side: f64| {
            let aside = |p: [f64; 2]| [p[0] + along[0] * side * 1e-5, p[1] + along[1] * side * 1e-5];
            pads.iter().any(|pad| enters_poly_xy(aside(s), aside(toe), &pad.closed_ccw))
        };
        if blocked(1.0) || (both_sides && blocked(-1.0)) { return None; }
        return Some(([toe[0], toe[1], target_z + side * width / ratio], width));
    }
    None
}

pub(crate) struct EdgePartition {
    pub exterior: Vec<(f64, f64)>,
    pub shared: Vec<(f64, f64, f64)>,
}

/// Partition pad edge `p_a -> p_b` into exterior terrain-meeting sub-intervals and shared intervals
/// abutting opposite edges of adjacent pads `(u0, u1, neighbor_target_z)`.
pub(crate) fn partition_pad_edge(
    pad_idx: usize,
    p_a: [f64; 2],
    p_b: [f64; 2],
    pads: &[ParsedPad],
) -> EdgePartition {
    let (dx, dy) = (p_b[0] - p_a[0], p_b[1] - p_a[1]);
    let len = dx.hypot(dy);
    if len <= 1e-12 {
        return EdgePartition { exterior: Vec::new(), shared: Vec::new() };
    }
    let (ux, uy) = (dx / len, dy / len);
    let mut shared = Vec::<(f64, f64, f64)>::new();
    for (j, other) in pads.iter().enumerate() {
        if j == pad_idx { continue; }
        for edge in other.closed_ccw.windows(2) {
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
            if u1 - u0 > 1e-9 { shared.push((u0, u1, other.target_z)); }
        }
    }
    shared.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));
    let mut exterior = Vec::<(f64, f64)>::new();
    let mut cursor = 0.0f64;
    for &(u0, u1, _) in &shared {
        if u0 > cursor + 1e-9 { exterior.push((cursor, u0)); }
        cursor = cursor.max(u1);
    }
    if 1.0 > cursor + 1e-9 { exterior.push((cursor, 1.0)); }
    EdgePartition { exterior, shared }
}
