// SPDX-License-Identifier: MPL-2.0
//! Local opening-window triangle clipping, exact patch-to-patch depth
//! coincidence, and bounded sweep-and-prune 2D convex interface-area math
//! for [`super::prove_ordered_layer_parts`] (#15940).

use super::axes::OpeningCavity;
use super::{COS_ALIGN, EPS_AREA};
use crate::{Mesh, Vector3};

pub(super) const MAX_SLICE_POLYS_PER_PART: usize = 512;
const MAX_POLY_PAIR_TESTS: usize = 4_096;
const MAX_RAW_PAIR_SCANS: usize = MAX_POLY_PAIR_TESTS * 4;
const MAX_CLIP_VERTS: usize = 8;
const MAX_INTERSECT_VERTS: usize = 24;

pub(super) struct BudgetExceeded;

/// Stack-backed clipped 2D polygon (`<= 7` vertices after clipping a triangle
/// against 4 axis-aligned planes). `Copy` avoids per-triangle heap `Vec` and
/// duplicate cap buffers in `-O3` WASM.
#[derive(Clone, Copy)]
pub(super) struct Poly2d {
    ord: u32,
    d_lo: f64,
    d_hi: f64,
    aabb: [f64; 4], // [u_lo, v_lo, u_hi, v_hi]
    verts: [[f64; 2]; MAX_CLIP_VERTS],
    len: u8,
    /// `+1` for `+d` cap, `-1` for `-d` cap, `0` for non-cap faces.
    cap_dir: i8,
}

impl Poly2d {
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    fn from_slice(ord: u32, d_lo: f64, d_hi: f64, cap_dir: i8, pts: &[[f64; 2]]) -> Self {
        let mut verts = [[0.0; 2]; MAX_CLIP_VERTS];
        let mut aabb = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        let n = pts.len().min(MAX_CLIP_VERTS);
        for (dst, &p) in verts[..n].iter_mut().zip(&pts[..n]) {
            *dst = p;
            aabb[0] = aabb[0].min(p[0]);
            aabb[1] = aabb[1].min(p[1]);
            aabb[2] = aabb[2].max(p[0]);
            aabb[3] = aabb[3].max(p[1]);
        }
        Self { ord, d_lo, d_hi, aabb, verts, len: n as u8, cap_dir }
    }

    fn as_slice(&self) -> &[[f64; 2]] {
        &self.verts[..usize::from(self.len)]
    }
}

pub(super) struct PartSlice {
    pub(super) d_lo: f64,
    pub(super) d_hi: f64,
    pub(super) polys: Vec<Poly2d>,
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn mesh_ranges_in_basis(
    mesh: &Mesh,
    u: Vector3<f64>,
    v: Vector3<f64>,
    d: Vector3<f64>,
) -> ((f64, f64), (f64, f64), (f64, f64)) {
    let (mut u_lo, mut u_hi) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut v_lo, mut v_hi) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut d_lo, mut d_hi) = (f64::INFINITY, f64::NEG_INFINITY);
    let o = mesh.origin;
    for p in mesh.positions.chunks_exact(3) {
        let w = Vector3::new(f64::from(p[0]) + o[0], f64::from(p[1]) + o[1], f64::from(p[2]) + o[2]);
        let (pu, pv, pd) = (w.dot(&u), w.dot(&v), w.dot(&d));
        u_lo = u_lo.min(pu);
        u_hi = u_hi.max(pu);
        v_lo = v_lo.min(pv);
        v_hi = v_hi.max(pv);
        d_lo = d_lo.min(pd);
        d_hi = d_hi.max(pd);
    }
    ((u_lo, u_hi), (v_lo, v_hi), (d_lo, d_hi))
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn extract_part_slice(
    mesh: &Mesh,
    sign: f64,
    c: &OpeningCavity,
    w_u: (f64, f64),
    w_v: (f64, f64),
    contact_tol: f64,
) -> Result<Option<PartSlice>, BudgetExceeded> {
    let o = mesh.origin;
    let project = |idx: u32| -> [f64; 3] {
        let b = idx as usize * 3;
        let w = Vector3::new(
            f64::from(mesh.positions[b]) + o[0],
            f64::from(mesh.positions[b + 1]) + o[1],
            f64::from(mesh.positions[b + 2]) + o[2],
        );
        [w.dot(&c.u), w.dot(&c.v), w.dot(&c.d)]
    };

    let (mut d_lo, mut d_hi) = (f64::INFINITY, f64::NEG_INFINITY);
    let mut polys = Vec::new();
    let mut clipped = [[0.0; 3]; MAX_CLIP_VERTS];

    for tri in mesh.indices.chunks_exact(3) {
        let (p0, p1, p2) = (project(tri[0]), project(tri[1]), project(tri[2]));
        if p0[0].max(p1[0]).max(p2[0]) < w_u.0 || p0[0].min(p1[0]).min(p2[0]) > w_u.1
            || p0[1].max(p1[1]).max(p2[1]) < w_v.0 || p0[1].min(p1[1]).min(p2[1]) > w_v.1
        {
            continue;
        }
        let clip_len = clip_tri_to_window([p0, p1, p2], w_u, w_v, &mut clipped);
        if clip_len < 3 {
            continue;
        }
        let (mut tri_d_lo, mut tri_d_hi) = (f64::INFINITY, f64::NEG_INFINITY);
        let mut pts2 = [[0.0; 2]; MAX_CLIP_VERTS];
        for (dst, pt) in pts2[..clip_len].iter_mut().zip(&clipped[..clip_len]) {
            tri_d_lo = tri_d_lo.min(pt[2]);
            tri_d_hi = tri_d_hi.max(pt[2]);
            *dst = [pt[0], pt[1]];
        }
        d_lo = d_lo.min(tri_d_lo);
        d_hi = d_hi.max(tri_d_hi);
        if signed_area_2d(&pts2[..clip_len]).abs() <= EPS_AREA {
            continue;
        }
        if polys.len() >= MAX_SLICE_POLYS_PER_PART {
            return Err(BudgetExceeded);
        }
        let e1 = Vector3::new(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
        let e2 = Vector3::new(p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]);
        let normal = e1.cross(&e2) * sign;
        let n_norm = normal.norm();
        let cap_dir = if n_norm > EPS_AREA && tri_d_hi - tri_d_lo <= contact_tol {
            let nd = normal.z / n_norm;
            if nd >= COS_ALIGN { 1 } else if nd <= -COS_ALIGN { -1 } else { 0 }
        } else {
            0
        };
        polys.push(Poly2d::from_slice(polys.len() as u32, tri_d_lo, tri_d_hi, cap_dir, &pts2[..clip_len]));
    }

    if !(d_lo.is_finite() && d_hi.is_finite() && d_hi - d_lo > 2.0 * contact_tol) {
        return Ok(None);
    }
    small_sort_polys(&mut polys);
    Ok(Some(PartSlice { d_lo, d_hi, polys }))
}

/// True iff opposing cap patches of `a` (`+d`) and `b` (`-d`) accumulate at
/// least `min_area` of 2D overlap where the two overlapping patches themselves
/// coincide within `tol` in depth. Fails closed (`false`) on budget exhaustion.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn shared_interface_meets(a: &PartSlice, b: &PartSlice, tol: f64, min_area: f64) -> bool {
    let mut total = 0.0;
    let mut pair_budget = MAX_POLY_PAIR_TESTS;
    let mut raw_budget = MAX_RAW_PAIR_SCANS;
    for pa in &a.polys {
        if pa.cap_dir <= 0 || a.d_hi - pa.d_hi > tol {
            continue;
        }
        for pb in &b.polys {
            if pb.cap_dir >= 0 {
                continue;
            }
            if raw_budget == 0 {
                return false;
            }
            raw_budget -= 1;
            if pb.aabb[0] >= pa.aabb[2] {
                break;
            }
            if pb.aabb[2] <= pa.aabb[0] || pb.aabb[3] <= pa.aabb[1] || pa.aabb[3] <= pb.aabb[1] {
                continue;
            }
            if pb.d_lo - b.d_lo > tol || pa.d_hi.max(pb.d_hi) - pa.d_lo.min(pb.d_lo) > tol {
                continue;
            }
            if pair_budget == 0 {
                return false;
            }
            pair_budget -= 1;
            total += convex_intersection_area(pa, pb);
            if total >= min_area {
                return true;
            }
        }
    }
    false
}

/// True iff 2D projections `a` and `b` overlap by at least `min_area`.
/// Returns `Err(BudgetExceeded)` on budget exhaustion so callers fail closed.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn polygons_overlap_exceeds(
    a: &[Poly2d],
    b: &[Poly2d],
    min_area: f64,
) -> Result<bool, BudgetExceeded> {
    let mut total = 0.0;
    let mut pair_budget = MAX_POLY_PAIR_TESTS;
    let mut raw_budget = MAX_RAW_PAIR_SCANS;
    for pa in a {
        for pb in b {
            if raw_budget == 0 {
                return Err(BudgetExceeded);
            }
            raw_budget -= 1;
            if pb.aabb[0] >= pa.aabb[2] {
                break;
            }
            if pb.aabb[2] <= pa.aabb[0] || pb.aabb[3] <= pa.aabb[1] || pa.aabb[3] <= pb.aabb[1] {
                continue;
            }
            if pair_budget == 0 {
                return Err(BudgetExceeded);
            }
            pair_budget -= 1;
            total += convex_intersection_area(pa, pb);
            if total >= min_area {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Single non-generic deterministic Shellsort for clipped-polygon (`<= 512`)
/// buffers. Preserves exact original order on equal `u_lo` ties via `ord: u32`.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn small_sort_polys(items: &mut [Poly2d]) {
    const GAPS: [usize; 6] = [132, 57, 23, 10, 4, 1];
    let n = items.len();
    for gap in GAPS {
        for i in gap..n {
            let mut j = i;
            while j >= gap {
                let lt = items[j]
                    .aabb[0]
                    .total_cmp(&items[j - gap].aabb[0])
                    .then_with(|| items[j].ord.cmp(&items[j - gap].ord))
                    .is_lt();
                if !lt {
                    break;
                }
                items.swap(j, j - gap);
                j -= gap;
            }
        }
    }
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn clip_poly_plane(
    poly: &[[f64; 3]],
    axis: usize,
    keep_ge: bool,
    bound: f64,
    out: &mut [[f64; 3]; MAX_CLIP_VERTS],
) -> usize {
    if poly.is_empty() {
        return 0;
    }
    let mut out_len = 0usize;
    let mut s = poly[poly.len() - 1];
    let mut ds = if keep_ge { s[axis] - bound } else { bound - s[axis] };
    for &p in poly {
        let dp = if keep_ge { p[axis] - bound } else { bound - p[axis] };
        // Strict sign crossing skips zero-length duplicates when a vertex lies on the clip plane,
        // keeping vertex count strictly `<= 7` across 4 axis-aligned clips.
        if ds != 0.0 && dp != 0.0 && (ds > 0.0) != (dp > 0.0) && out_len < MAX_CLIP_VERTS {
            let t = (ds / (ds - dp)).clamp(0.0, 1.0);
            out[out_len] = [s[0] + t * (p[0] - s[0]), s[1] + t * (p[1] - s[1]), s[2] + t * (p[2] - s[2])];
            out_len += 1;
        }
        if dp >= 0.0 && out_len < MAX_CLIP_VERTS {
            out[out_len] = p;
            out_len += 1;
        }
        s = p;
        ds = dp;
    }
    out_len
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn clip_tri_to_window(
    tri: [[f64; 3]; 3],
    w_u: (f64, f64),
    w_v: (f64, f64),
    buf: &mut [[f64; 3]; MAX_CLIP_VERTS],
) -> usize {
    let planes = [(0, true, w_u.0), (0, false, w_u.1), (1, true, w_v.0), (1, false, w_v.1)];
    let mut scratch = [[0.0; 3]; MAX_CLIP_VERTS];
    buf[..3].copy_from_slice(&tri);
    let mut len = 3usize;
    for (step, (axis, keep_ge, bound)) in planes.into_iter().enumerate() {
        len = if step.is_multiple_of(2) {
            clip_poly_plane(&buf[..len], axis, keep_ge, bound, &mut scratch)
        } else {
            clip_poly_plane(&scratch[..len], axis, keep_ge, bound, buf)
        };
        if len == 0 {
            return 0;
        }
    }
    len
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn signed_area_2d(poly: &[[f64; 2]]) -> f64 {
    if poly.len() < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for (i, &a) in poly.iter().enumerate() {
        let b = poly[(i + 1) % poly.len()];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    0.5 * sum
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn convex_intersection_area(a: &Poly2d, b: &Poly2d) -> f64 {
    let (a_slice, b_slice) = (a.as_slice(), b.as_slice());
    if a_slice.len() < 3 || b_slice.len() < 3
        || a.aabb[2] <= b.aabb[0] || b.aabb[2] <= a.aabb[0]
        || a.aabb[3] <= b.aabb[1] || b.aabb[3] <= a.aabb[1]
    {
        return 0.0;
    }
    let mut subject = [[0.0; 2]; MAX_INTERSECT_VERTS];
    let mut subj_len = a_slice.len();
    subject[..subj_len].copy_from_slice(a_slice);

    let mut clip = [[0.0; 2]; MAX_CLIP_VERTS];
    let clip_len = b_slice.len();
    clip[..clip_len].copy_from_slice(b_slice);
    if signed_area_2d(&clip[..clip_len]) < 0.0 {
        clip[..clip_len].reverse();
    }

    let cross = |e0: [f64; 2], e1: [f64; 2], p: [f64; 2]| {
        (e1[0] - e0[0]) * (p[1] - e0[1]) - (e1[1] - e0[1]) * (p[0] - e0[0])
    };
    let mut out = [[0.0; 2]; MAX_INTERSECT_VERTS];
    for (i, &e0) in clip[..clip_len].iter().enumerate() {
        if subj_len == 0 {
            return 0.0;
        }
        let e1 = clip[(i + 1) % clip_len];
        let mut out_len = 0usize;
        let mut s = subject[subj_len - 1];
        let mut ds = cross(e0, e1, s);
        for &p in &subject[..subj_len] {
            let dp = cross(e0, e1, p);
            if (ds >= -EPS_AREA) != (dp >= -EPS_AREA) {
                let denom = ds - dp;
                if denom.abs() > 1.0e-18 && out_len < MAX_INTERSECT_VERTS {
                    let t = (ds / denom).clamp(0.0, 1.0);
                    out[out_len] = [s[0] + t * (p[0] - s[0]), s[1] + t * (p[1] - s[1])];
                    out_len += 1;
                }
            }
            if dp >= -EPS_AREA && out_len < MAX_INTERSECT_VERTS {
                out[out_len] = p;
                out_len += 1;
            }
            s = p;
            ds = dp;
        }
        subject[..out_len].copy_from_slice(&out[..out_len]);
        subj_len = out_len;
    }
    signed_area_2d(&subject[..subj_len]).abs()
}

#[cfg(test)]
pub(super) fn cap_tie_test_slice(
    d_lo: f64,
    d_hi: f64,
    pos_rects: &[[f64; 4]],
    neg_rects: &[[f64; 4]],
) -> PartSlice {
    let mut polys = Vec::with_capacity(pos_rects.len() + neg_rects.len());
    for &[u0, v0, u1, v1] in pos_rects {
        polys.push(Poly2d::from_slice(polys.len() as u32, d_hi, d_hi, 1, &[[u0, v0], [u1, v0], [u1, v1], [u0, v1]]));
    }
    for &[u0, v0, u1, v1] in neg_rects {
        polys.push(Poly2d::from_slice(polys.len() as u32, d_lo, d_lo, -1, &[[u0, v0], [u1, v0], [u1, v1], [u0, v1]]));
    }
    small_sort_polys(&mut polys);
    PartSlice { d_lo, d_hi, polys }
}
