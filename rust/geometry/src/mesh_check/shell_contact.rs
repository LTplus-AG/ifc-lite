// SPDX-License-Identifier: MPL-2.0
//! Exact closed triangle-triangle and shell-disjointness predicates for the
//! cold mixed-winding check (#14997). Uses Shewchuk's adaptive `orient3d` and
//! `orient2d` directly without the CSG `NearBand` flush tolerance so strictly
//! separated thin-walled cavities stay checked.

use crate::kernel::predicates::orient3d_explicit;
use crate::kernel::Sign;
use crate::math::geom2d::{orientation, segments_intersect};

/// Combined work cap for triangle-disjointness and solid-angle containment.
pub(super) const MAX_WINDING_WORK: usize = 1 << 20;
const TRI_PAIR_COST: usize = 16;

/// Return `Some(true)` iff no closed triangle of `a_tris` intersects or touches
/// any closed triangle of `b_tris` within their shared AABB `(overlap_min,
/// overlap_max)`, `Some(false)` on any boundary contact/crossing, or `None` on
/// budget overflow.
#[cold]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn shells_disjoint(
    tri_of: &dyn Fn(usize) -> [[f64; 3]; 3],
    a_tris: &[usize],
    b_tris: &[usize],
    overlap_min: &[f64; 3],
    overlap_max: &[f64; 3],
    work: &mut usize,
) -> Option<bool> {
    *work = work.saturating_add(a_tris.len());
    if *work > MAX_WINDING_WORK {
        return None;
    }
    let mut relevant_a: Vec<([[f64; 3]; 3], [f64; 3], [f64; 3])> = Vec::new();
    for &ti in a_tris {
        let tri = tri_of(ti);
        let (a_min, a_max) = tri_bounds(&tri);
        if boxes_overlap(&a_min, &a_max, overlap_min, overlap_max) {
            relevant_a.push((tri, a_min, a_max));
        }
    }
    if relevant_a.is_empty() {
        return Some(true);
    }
    for &ti_b in b_tris {
        *work = work.saturating_add(1);
        if *work > MAX_WINDING_WORK {
            return None;
        }
        let t_b = tri_of(ti_b);
        let (b_min, b_max) = tri_bounds(&t_b);
        if !boxes_overlap(&b_min, &b_max, overlap_min, overlap_max) {
            continue;
        }
        *work = work.saturating_add(relevant_a.len());
        if *work > MAX_WINDING_WORK {
            return None;
        }
        for (t_a, a_min, a_max) in &relevant_a {
            if !boxes_overlap(&b_min, &b_max, a_min, a_max) {
                continue;
            }
            *work = work.saturating_add(TRI_PAIR_COST);
            if *work > MAX_WINDING_WORK {
                return None;
            }
            if triangles_touch_or_intersect(t_a, &t_b) {
                return Some(false);
            }
        }
    }
    Some(true)
}

#[inline]
pub(super) fn boxes_overlap(
    a_min: &[f64; 3],
    a_max: &[f64; 3],
    b_min: &[f64; 3],
    b_max: &[f64; 3],
) -> bool {
    (0..3).all(|k| a_min[k] <= b_max[k] && b_min[k] <= a_max[k])
}

#[cold]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn triangles_touch_or_intersect(t1: &[[f64; 3]; 3], t2: &[[f64; 3]; 3]) -> bool {
    match (projection_plane(t1), projection_plane(t2)) {
        (Some(uv1), Some(uv2)) => {
            let s1 = plane_signs(t2, t1);
            if strictly_one_side(s1) {
                return false;
            }
            let s2 = plane_signs(t1, t2);
            if strictly_one_side(s2) {
                return false;
            }
            if s1 == [Sign::Zero; 3] {
                return coplanar_triangles_overlap(t1, t2, uv2);
            }
            if s2 == [Sign::Zero; 3] {
                return coplanar_triangles_overlap(t1, t2, uv1);
            }
            any_edge_meets_tri(t1, s1, t2, uv2) || any_edge_meets_tri(t2, s2, t1, uv1)
        }
        (Some(uv1), None) => degenerate_meets_tri(t2, t1, uv1),
        (None, Some(uv2)) => degenerate_meets_tri(t1, t2, uv2),
        (None, None) => true,
    }
}

fn degenerate_meets_tri(
    deg: &[[f64; 3]; 3],
    tri: &[[f64; 3]; 3],
    uv: (usize, usize),
) -> bool {
    let sd = plane_signs(tri, deg);
    if strictly_one_side(sd) {
        return false;
    }
    if sd == [Sign::Zero; 3] {
        return coplanar_triangles_overlap(deg, tri, uv);
    }
    any_edge_meets_tri(deg, sd, tri, uv)
}

fn any_edge_meets_tri(
    src: &[[f64; 3]; 3],
    signs: [Sign; 3],
    tri: &[[f64; 3]; 3],
    uv: (usize, usize),
) -> bool {
    for i in 0..3 {
        let j = (i + 1) % 3;
        let (p, q, sp, sq) = (src[i], src[j], signs[i], signs[j]);
        let hit = match (sp, sq) {
            (Sign::Zero, Sign::Zero) => coplanar_segment_meets_tri(p, q, tri, uv),
            (Sign::Zero, _) => point_in_closed_tri_2d(proj(p, uv), proj_tri(tri, uv)),
            (_, Sign::Zero) => point_in_closed_tri_2d(proj(q, uv), proj_tri(tri, uv)),
            (a, b) if a == b => false,
            _ => {
                let (pp, qq) = if sp == Sign::Positive { (p, q) } else { (q, p) };
                orient3d_explicit(pp, qq, tri[0], tri[1]) != Sign::Positive
                    && orient3d_explicit(pp, qq, tri[1], tri[2]) != Sign::Positive
                    && orient3d_explicit(pp, qq, tri[2], tri[0]) != Sign::Positive
            }
        };
        if hit {
            return true;
        }
    }
    false
}

#[cold]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn coplanar_triangles_overlap(
    t1: &[[f64; 3]; 3],
    t2: &[[f64; 3]; 3],
    uv: (usize, usize),
) -> bool {
    let a = proj_tri(t1, uv);
    let b = proj_tri(t2, uv);
    for i in 0..3 {
        let (a0, a1) = (a[i], a[(i + 1) % 3]);
        for j in 0..3 {
            if segments_intersect(a0, a1, b[j], b[(j + 1) % 3]) {
                return true;
            }
        }
    }
    point_in_closed_tri_2d(a[0], b) || point_in_closed_tri_2d(b[0], a)
}

fn coplanar_segment_meets_tri(
    p: [f64; 3],
    q: [f64; 3],
    tri: &[[f64; 3]; 3],
    uv: (usize, usize),
) -> bool {
    let (p2, q2) = (proj(p, uv), proj(q, uv));
    let t2 = proj_tri(tri, uv);
    point_in_closed_tri_2d(p2, t2)
        || point_in_closed_tri_2d(q2, t2)
        || (0..3).any(|k| segments_intersect(p2, q2, t2[k], t2[(k + 1) % 3]))
}

#[inline]
fn plane_signs(plane: &[[f64; 3]; 3], pts: &[[f64; 3]; 3]) -> [Sign; 3] {
    [
        orient3d_explicit(plane[0], plane[1], plane[2], pts[0]),
        orient3d_explicit(plane[0], plane[1], plane[2], pts[1]),
        orient3d_explicit(plane[0], plane[1], plane[2], pts[2]),
    ]
}

#[inline]
fn strictly_one_side(s: [Sign; 3]) -> bool {
    s[0] != Sign::Zero && s[0] == s[1] && s[1] == s[2]
}

#[inline]
fn projection_plane(t: &[[f64; 3]; 3]) -> Option<(usize, usize)> {
    let ab = [t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]];
    let ac = [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]];
    let n = [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
    ];
    let (ax, ay, az) = (n[0].abs(), n[1].abs(), n[2].abs());
    let primary = if ax >= ay && ax >= az {
        (1, 2)
    } else if ay >= az {
        (0, 2)
    } else {
        (0, 1)
    };
    let non_deg = |uv: (usize, usize)| {
        let p = proj_tri(t, uv);
        orientation(p[0], p[1], p[2]) != 0
    };
    if non_deg(primary) {
        return Some(primary);
    }
    [(1, 2), (0, 2), (0, 1)]
        .into_iter()
        .find(|&uv| uv != primary && non_deg(uv))
}

#[inline]
fn proj(p: [f64; 3], uv: (usize, usize)) -> [f64; 2] {
    [p[uv.0], p[uv.1]]
}

#[inline]
fn proj_tri(t: &[[f64; 3]; 3], uv: (usize, usize)) -> [[f64; 2]; 3] {
    [proj(t[0], uv), proj(t[1], uv), proj(t[2], uv)]
}

#[inline]
fn point_in_closed_tri_2d(p: [f64; 2], tri: [[f64; 2]; 3]) -> bool {
    let w = orientation(tri[0], tri[1], tri[2]);
    w != 0
        && orientation(tri[0], tri[1], p) * w >= 0
        && orientation(tri[1], tri[2], p) * w >= 0
        && orientation(tri[2], tri[0], p) * w >= 0
}

#[inline]
pub(super) fn tri_bounds(t: &[[f64; 3]; 3]) -> ([f64; 3], [f64; 3]) {
    let (mut lo, mut hi) = (t[0], t[0]);
    for p in &t[1..] {
        for k in 0..3 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    (lo, hi)
}
