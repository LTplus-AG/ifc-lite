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

pub(super) struct BudgetExceeded;

pub(super) struct Poly2d {
    ord: u32,
    aabb: [f64; 4], // [u_lo, v_lo, u_hi, v_hi]
    verts: Vec<[f64; 2]>,
}

impl Poly2d {
    fn new(ord: u32, verts: Vec<[f64; 2]>) -> Self {
        let aabb = verts.iter().fold(
            [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY],
            |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])],
        );
        Self { ord, aabb, verts }
    }
}

struct CapPoly {
    d_lo: f64,
    d_hi: f64,
    poly: Poly2d,
}

pub(super) struct PartSlice {
    pub(super) d_lo: f64,
    pub(super) d_hi: f64,
    pos_caps: Vec<CapPoly>,
    neg_caps: Vec<CapPoly>,
    pub(super) any_2d: Vec<Poly2d>,
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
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

#[cfg_attr(target_arch = "wasm32", inline(never))]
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
    let (mut pos_caps, mut neg_caps, mut any_2d) = (Vec::new(), Vec::new(), Vec::new());

    for tri in mesh.indices.chunks_exact(3) {
        let (p0, p1, p2) = (project(tri[0]), project(tri[1]), project(tri[2]));
        if p0[0].max(p1[0]).max(p2[0]) < w_u.0 || p0[0].min(p1[0]).min(p2[0]) > w_u.1
            || p0[1].max(p1[1]).max(p2[1]) < w_v.0 || p0[1].min(p1[1]).min(p2[1]) > w_v.1
        {
            continue;
        }
        let clipped = clip_tri_to_window([p0, p1, p2], w_u, w_v);
        if clipped.len() < 3 {
            continue;
        }
        let (mut tri_d_lo, mut tri_d_hi) = (f64::INFINITY, f64::NEG_INFINITY);
        for pt in &clipped {
            tri_d_lo = tri_d_lo.min(pt[2]);
            tri_d_hi = tri_d_hi.max(pt[2]);
        }
        d_lo = d_lo.min(tri_d_lo);
        d_hi = d_hi.max(tri_d_hi);

        let verts: Vec<[f64; 2]> = clipped.iter().map(|pt| [pt[0], pt[1]]).collect();
        if signed_area_2d(&verts).abs() <= EPS_AREA {
            continue;
        }
        if any_2d.len() >= MAX_SLICE_POLYS_PER_PART {
            return Err(BudgetExceeded);
        }
        let poly = Poly2d::new(any_2d.len() as u32, verts);
        let e1 = Vector3::new(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
        let e2 = Vector3::new(p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]);
        let normal = e1.cross(&e2) * sign;
        let n_norm = normal.norm();
        if n_norm > EPS_AREA && tri_d_hi - tri_d_lo <= contact_tol {
            let nd = normal.z / n_norm;
            let target = if nd >= COS_ALIGN {
                Some(&mut pos_caps)
            } else if nd <= -COS_ALIGN {
                Some(&mut neg_caps)
            } else {
                None
            };
            if let Some(caps) = target {
                caps.push(CapPoly {
                    d_lo: tri_d_lo,
                    d_hi: tri_d_hi,
                    poly: Poly2d { ord: poly.ord, aabb: poly.aabb, verts: poly.verts.clone() },
                });
            }
        }
        any_2d.push(poly);
    }

    if !(d_lo.is_finite() && d_hi.is_finite() && d_hi - d_lo > 2.0 * contact_tol) {
        return Ok(None);
    }
    small_sort(&mut pos_caps, cap_u_lt);
    small_sort(&mut neg_caps, cap_u_lt);
    small_sort(&mut any_2d, poly_u_lt);
    Ok(Some(PartSlice { d_lo, d_hi, pos_caps, neg_caps, any_2d }))
}

/// True iff opposing cap patches of `a` (`+d`) and `b` (`-d`) accumulate at
/// least `min_area` of 2D overlap where the two overlapping patches themselves
/// coincide within `tol` in depth. Fails closed (`false`) on budget exhaustion.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn shared_interface_meets(a: &PartSlice, b: &PartSlice, tol: f64, min_area: f64) -> bool {
    let mut total = 0.0;
    let mut pair_budget = MAX_POLY_PAIR_TESTS;
    let mut raw_budget = MAX_RAW_PAIR_SCANS;
    for pa in &a.pos_caps {
        if a.d_hi - pa.d_hi > tol {
            continue;
        }
        for pb in &b.neg_caps {
            if raw_budget == 0 {
                return false;
            }
            raw_budget -= 1;
            if pb.poly.aabb[0] >= pa.poly.aabb[2] {
                break;
            }
            if pb.poly.aabb[2] <= pa.poly.aabb[0]
                || pb.poly.aabb[3] <= pa.poly.aabb[1]
                || pa.poly.aabb[3] <= pb.poly.aabb[1]
            {
                continue;
            }
            if pb.d_lo - b.d_lo > tol || pa.d_hi.max(pb.d_hi) - pa.d_lo.min(pb.d_lo) > tol {
                continue;
            }
            if pair_budget == 0 {
                return false;
            }
            pair_budget -= 1;
            total += convex_intersection_area(&pa.poly, &pb.poly);
            if total >= min_area {
                return true;
            }
        }
    }
    false
}

/// True iff 2D projections `a` and `b` overlap by at least `min_area`.
/// Returns `Err(BudgetExceeded)` on budget exhaustion so callers fail closed.
#[cfg_attr(target_arch = "wasm32", inline(never))]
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

/// Deterministic Shellsort for bounded active-slice (`<= 64`) and
/// clipped-polygon (`<= 512`) buffers without monomorphizing `std`'s
/// driftsort across multiple element/closure types in `-O3` WASM.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn small_sort<T>(items: &mut [T], lt: fn(&T, &T) -> bool) {
    const GAPS: [usize; 6] = [132, 57, 23, 10, 4, 1];
    let n = items.len();
    for gap in GAPS {
        for i in gap..n {
            let mut j = i;
            while j >= gap && lt(&items[j], &items[j - gap]) {
                items.swap(j, j - gap);
                j -= gap;
            }
        }
    }
}

fn cap_u_lt(a: &CapPoly, b: &CapPoly) -> bool {
    poly_u_lt(&a.poly, &b.poly)
}

fn poly_u_lt(a: &Poly2d, b: &Poly2d) -> bool {
    a.aabb[0].total_cmp(&b.aabb[0]).then_with(|| a.ord.cmp(&b.ord)).is_lt()
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn clip_poly_plane(poly: &[[f64; 3]], axis: usize, keep_ge: bool, bound: f64) -> Vec<[f64; 3]> {
    if poly.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(poly.len() + 1);
    let mut s = poly[poly.len() - 1];
    let mut ds = if keep_ge { s[axis] - bound } else { bound - s[axis] };
    for &p in poly {
        let dp = if keep_ge { p[axis] - bound } else { bound - p[axis] };
        if (ds >= 0.0) != (dp >= 0.0) {
            let t = (ds / (ds - dp)).clamp(0.0, 1.0);
            out.push([s[0] + t * (p[0] - s[0]), s[1] + t * (p[1] - s[1]), s[2] + t * (p[2] - s[2])]);
        }
        if dp >= 0.0 {
            out.push(p);
        }
        s = p;
        ds = dp;
    }
    out
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn clip_tri_to_window(tri: [[f64; 3]; 3], w_u: (f64, f64), w_v: (f64, f64)) -> Vec<[f64; 3]> {
    let planes = [(0, true, w_u.0), (0, false, w_u.1), (1, true, w_v.0), (1, false, w_v.1)];
    let mut poly = tri.to_vec();
    for (axis, keep_ge, bound) in planes {
        poly = clip_poly_plane(&poly, axis, keep_ge, bound);
        if poly.is_empty() {
            break;
        }
    }
    poly
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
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

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn convex_intersection_area(a: &Poly2d, b: &Poly2d) -> f64 {
    if a.verts.len() < 3 || b.verts.len() < 3 {
        return 0.0;
    }
    if a.aabb[2] <= b.aabb[0] || b.aabb[2] <= a.aabb[0] || a.aabb[3] <= b.aabb[1] || b.aabb[3] <= a.aabb[1] {
        return 0.0;
    }
    let mut subject = a.verts.clone();
    let mut clip = b.verts.clone();
    if signed_area_2d(&clip) < 0.0 {
        clip.reverse();
    }
    let cross = |e0: [f64; 2], e1: [f64; 2], p: [f64; 2]| {
        (e1[0] - e0[0]) * (p[1] - e0[1]) - (e1[1] - e0[1]) * (p[0] - e0[0])
    };
    for (i, &e0) in clip.iter().enumerate() {
        if subject.is_empty() {
            return 0.0;
        }
        let e1 = clip[(i + 1) % clip.len()];
        let mut out = Vec::with_capacity(subject.len() + 1);
        let mut s = subject[subject.len() - 1];
        let mut ds = cross(e0, e1, s);
        for &p in &subject {
            let dp = cross(e0, e1, p);
            if (ds >= -EPS_AREA) != (dp >= -EPS_AREA) {
                let denom = ds - dp;
                if denom.abs() > 1.0e-18 {
                    let t = (ds / denom).clamp(0.0, 1.0);
                    out.push([s[0] + t * (p[0] - s[0]), s[1] + t * (p[1] - s[1])]);
                }
            }
            if dp >= -EPS_AREA {
                out.push(p);
            }
            s = p;
            ds = dp;
        }
        subject = out;
    }
    signed_area_2d(&subject).abs()
}

#[cfg(test)]
pub(super) fn cap_tie_test_slice(
    d_lo: f64,
    d_hi: f64,
    pos_rects: &[[f64; 4]],
    neg_rects: &[[f64; 4]],
) -> PartSlice {
    let make = |rects: &[[f64; 4]], d: f64| -> Vec<CapPoly> {
        let mut caps: Vec<CapPoly> = rects.iter().enumerate().map(|(i, &[u0, v0, u1, v1])| CapPoly {
            d_lo: d, d_hi: d, poly: Poly2d::new(i as u32, vec![[u0, v0], [u1, v0], [u1, v1], [u0, v1]]),
        }).collect();
        small_sort(&mut caps, cap_u_lt);
        caps
    };
    PartSlice { d_lo, d_hi, pos_caps: make(pos_rects, d_hi), neg_caps: make(neg_rects, d_lo), any_2d: Vec::new() }
}
