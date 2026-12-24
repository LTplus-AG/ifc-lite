// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY on the cold path when Stage 1 left at least one orientable,
//! consistently-wound open component under an exact weld. Each open component
//! carries one non-degenerate open slot from Stage 1; if neither endpoint has
//! another welded vertex within the Stage-2 tolerance (probed in O(1) via
//! Stage 1's `vid_of` map or a tiny `vpos` scan), the component rejects with
//! zero link scans, zero BFS, and zero heap allocations. Surviving candidates
//! pair opposite boundary edges by endpoint distance (`BASE_TOL` + capped f32
//! ULP slack) via a 1D sweep.

use super::adjacency::{EdgeAdjacency, NONMANIFOLD, PAYLOAD_MASK, UNPAIRED};
use super::nesting::ClosedSpan;
use super::weld::WELD_SCALE;
use super::OrientVerdict;
use crate::kernel::signed_volume::tetra_volume6;
use crate::Mesh;
use rustc_hash::FxHashMap;

const BASE_TOL: f64 = 2.0e-5;
const BASE_TOL_SQ: f64 = BASE_TOL * BASE_TOL;
const MAX_ULP_SLACK: f64 = 6.2e-5;
const MAX_AXIS_DIFF: f64 = BASE_TOL + MAX_ULP_SLACK;
const MAX_AXIS_DIFF_F32: f32 = 8.3e-5;
const KEY_TOL: f64 = 3.51 * MAX_AXIS_DIFF;

const UNPAIRED_PARTNER: u32 = u32::MAX;
const AMBIGUOUS: u32 = u32::MAX - 1;
const PAIR_WORK_BUDGET: usize = 16_384;

#[inline(always)]
fn g(s: &[u32], i: usize) -> u32 { s.get(i).copied().unwrap_or(0) }

#[inline(always)]
fn set(s: &mut [u32], i: usize, v: u32) { if let Some(x) = s.get_mut(i) { *x = v; } }

#[inline(always)]
fn gp(pts: &[[f32; 3]], v: u32) -> [f32; 3] { pts.get(v as usize).copied().unwrap_or([0.0; 3]) }

#[cold]
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(super) fn try_repair_open(
    mesh: &Mesh, indexed: bool, corner: &[u32],
    vid_of: &FxHashMap<(i64, i64, i64), u32>, vpos: &[[f64; 3]],
    edge_tris: &EdgeAdjacency, visited: &mut [bool], stack: &mut Vec<usize>,
    flip: &[bool], open_seeds: &[u32], closed_tris: &mut Vec<usize>,
    closed_spans: &mut Vec<ClosedSpan>, verdict: &mut OrientVerdict,
) {
    let Some(links) = edge_tris.dense_links() else { return; };
    let pts = mesh.positions.as_chunks::<3>().0;
    let indices = &mesh.indices;

    // O(1) zero-allocation reject: an open component can only close if its
    // recorded open edge is UNPAIRED and at least one endpoint has a distinct
    // welded vertex within Stage-2 tolerance (otherwise Stage 1 would have paired it).
    let mut any_candidate = false;
    for pair in open_seeds.chunks_exact(2) {
        let os = pair[1] as usize;
        if g(links, os) == UNPAIRED && edge_has_near_vertex(vid_of, vpos, pts, indices, indexed, corner, os) {
            any_candidate = true;
            break;
        }
    }
    if !any_candidate { return; }

    let n_comps = open_seeds.len() / 2;
    let mut any_still_open = (closed_spans.len() + n_comps) != verdict.components as usize
        || closed_spans.iter().any(|s| s.end - s.start <= 1);

    visited.fill(false);
    let mut edge_slots: Vec<u32> = Vec::new();
    let mut meta: Vec<u32> = vec![0; n_comps * 2];
    let (uf, group_ok) = meta.split_at_mut(n_comps);

    for (c, pair) in open_seeds.chunks_exact(2).enumerate() {
        set(uf, c, c as u32);
        let os = pair[1] as usize;
        let slot_start = edge_slots.len();
        let ok = g(links, os) == UNPAIRED
            && edge_has_near_vertex(vid_of, vpos, pts, indices, indexed, corner, os)
            && walk_comp(links, indices, indexed, corner, visited, stack, pair[0] as usize, Some((&mut edge_slots, c as u32)), None);
        if ok && edge_slots.len() > slot_start {
            set(group_ok, c, 1);
        } else {
            edge_slots.truncate(slot_start);
            any_still_open = true;
        }
    }

    let n = edge_slots.len() / 2;
    if n < 2 { return; }

    let mut buf: Vec<u32> = vec![UNPAIRED_PARTNER; n * 3];
    let (keys, rest) = buf.split_at_mut(n);
    let (order, partner) = rest.split_at_mut(n);
    for ei in 0..n {
        set(keys, ei, f32_sort_key(edge_key(pts, indices, g(&edge_slots, ei * 2) as usize) as f32));
        set(order, ei, ei as u32);
    }
    sort_by_key(order, keys);

    let mut work = 0usize;
    for a in 0..n {
        let iu = g(order, a) as usize;
        let si = g(&edge_slots, iu * 2) as usize;
        let limit = f32_sort_key((edge_key(pts, indices, si) + KEY_TOL) as f32).saturating_add(2);
        let mut b = a + 1;
        while b < n {
            let ju = g(order, b) as usize;
            if g(keys, ju) > limit { break; }
            work += 1;
            if work > PAIR_WORK_BUDGET { return; }
            let sj = g(&edge_slots, ju * 2) as usize;
            if si / 3 != sj / 3 {
                let (a0, b0) = (g(indices, si), g(indices, next_slot(si)));
                let (a1, b1) = (g(indices, sj), g(indices, next_slot(sj)));
                if close_pts(gp(pts, a0), gp(pts, b1)) && close_pts(gp(pts, b0), gp(pts, a1)) {
                    let pi = if g(partner, iu) == UNPAIRED_PARTNER { ju as u32 } else { AMBIGUOUS };
                    let pj = if g(partner, ju) == UNPAIRED_PARTNER { iu as u32 } else { AMBIGUOUS };
                    set(partner, iu, pi);
                    set(partner, ju, pj);
                }
            }
            b += 1;
        }
    }

    for ei in 0..n {
        let c = g(&edge_slots, ei * 2 + 1);
        let p = g(partner, ei);
        if p < AMBIGUOUS && g(partner, p as usize) == ei as u32 {
            let (ra, rb) = (uf_find(uf, c), uf_find(uf, g(&edge_slots, p as usize * 2 + 1)));
            if ra < rb { set(uf, rb as usize, ra); } else if rb < ra { set(uf, ra as usize, rb); }
        } else {
            set(group_ok, c as usize, 0);
        }
    }
    for c in 0..n_comps {
        let r = uf_find(uf, c as u32) as usize;
        if g(group_ok, c) == 0 { set(group_ok, r, 0); }
    }
    let mut any_closed = false;
    for r in 0..n_comps {
        if uf_find(uf, r as u32) as usize == r && g(group_ok, r) != 0 { any_closed = true; }
    }
    if !any_closed { return; }

    visited.fill(false);
    let mut merged_reduction = 0u32;
    for r in 0..n_comps {
        if uf_find(uf, r as u32) as usize != r { continue; }
        if g(group_ok, r) == 0 { any_still_open = true; continue; }
        let span_start = closed_tris.len();
        let mut members = 0u32;
        for c in r..n_comps {
            if uf_find(uf, c as u32) as usize != r { continue; }
            walk_comp(links, indices, indexed, corner, visited, stack, g(open_seeds, c * 2) as usize, None, Some(closed_tris));
            members += 1;
        }
        let group = &closed_tris[span_start..];
        if group.len() <= 1 {
            closed_tris.truncate(span_start);
            any_still_open = true;
            continue;
        }
        let vol6 = closed_vol6(group, indices, indexed, corner, vpos);
        closed_spans.push(ClosedSpan::new(span_start, group, flip, vol6));
        merged_reduction += members - 1;
    }
    verdict.components -= merged_reduction;
    if !any_still_open { verdict.all_closed = true; }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn edge_has_near_vertex(
    vid_of: &FxHashMap<(i64, i64, i64), u32>, vpos: &[[f64; 3]],
    pts: &[[f32; 3]], indices: &[u32], indexed: bool, corner: &[u32], slot: usize,
) -> bool {
    let next = next_slot(slot);
    let (va, vb) = (g(indices, slot), g(indices, next));
    point_has_near_vertex(vid_of, vpos, gp(pts, va), weld_id(indexed, corner, va, slot))
        || point_has_near_vertex(vid_of, vpos, gp(pts, vb), weld_id(indexed, corner, vb, next))
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn point_has_near_vertex(
    vid_of: &FxHashMap<(i64, i64, i64), u32>, vpos: &[[f64; 3]], p: [f32; 3], my_vid: u32,
) -> bool {
    let mut lo = [0i64; 3];
    let mut hi = [0i64; 3];
    let mut margin = [0.0f64; 3];
    let mut tol = [0.0f64; 3];
    let mut cells = 1u64;
    for k in 0..3 {
        let mag_hi = (p[k].abs() + MAX_AXIS_DIFF_F32).min(1024.0);
        let ulp_hi = ((f32::from_bits(mag_hi.to_bits() + 1) - mag_hi) as f64).min(MAX_ULP_SLACK);
        tol[k] = BASE_TOL + ulp_hi;
        margin[k] = 0.500_001 + ulp_hi * WELD_SCALE;
        let ps = p[k] as f64 * WELD_SCALE;
        let ts = tol[k] * WELD_SCALE;
        lo[k] = (ps - ts - 0.500_001).ceil() as i64;
        hi[k] = (ps + ts + 0.500_001).floor() as i64;
        cells = cells.saturating_mul((hi[k] - lo[k] + 1).max(0) as u64);
    }
    if (vpos.len() as u64) <= cells.saturating_mul(3) {
        for (vid, q) in vpos.iter().enumerate() {
            if vid as u32 == my_vid { continue; }
            if (q[0] - p[0] as f64).abs() <= tol[0] + 0.51e-5
                && (q[1] - p[1] as f64).abs() <= tol[1] + 0.51e-5
                && (q[2] - p[2] as f64).abs() <= tol[2] + 0.51e-5
            {
                return true;
            }
        }
        return false;
    }
    if cells > 2048 { return true; }
    let ps = [p[0] as f64 * WELD_SCALE, p[1] as f64 * WELD_SCALE, p[2] as f64 * WELD_SCALE];
    for gx in lo[0]..=hi[0] {
        let rx = ((ps[0] - gx as f64).abs() - margin[0]).max(0.0);
        let rx2 = rx * rx;
        if rx2 > 4.0001 { continue; }
        for gy in lo[1]..=hi[1] {
            let ry = ((ps[1] - gy as f64).abs() - margin[1]).max(0.0);
            let rxy2 = rx2 + ry * ry;
            if rxy2 > 4.0001 { continue; }
            for gz in lo[2]..=hi[2] {
                let rz = ((ps[2] - gz as f64).abs() - margin[2]).max(0.0);
                if rxy2 + rz * rz <= 4.0001 {
                    if let Some(&vid) = vid_of.get(&(gx, gy, gz)) {
                        if vid != my_vid { return true; }
                    }
                }
            }
        }
    }
    false
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
#[allow(clippy::too_many_arguments)]
fn walk_comp(
    links: &[u32], indices: &[u32], indexed: bool, corner: &[u32],
    visited: &mut [bool], stack: &mut Vec<usize>, seed: usize,
    mut slots_out: Option<(&mut Vec<u32>, u32)>, mut tris_out: Option<&mut Vec<usize>>,
) -> bool {
    stack.clear();
    stack.push(seed);
    if let Some(v) = visited.get_mut(seed) { *v = true; }
    while let Some(t) = stack.pop() {
        if let Some(ref mut out) = tris_out { out.push(t); }
        let base = t * 3;
        for s in 0..3 {
            let half = base + s;
            let val = g(links, half);
            if val < NONMANIFOLD {
                let nb = (val & PAYLOAD_MASK) as usize / 3;
                if let Some(v) = visited.get_mut(nb) {
                    if !*v { *v = true; stack.push(nb); }
                }
            } else if let Some((ref mut out, comp_id)) = slots_out {
                if val == NONMANIFOLD { return false; }
                let next = if s == 2 { base } else { half + 1 };
                let (va, vb) = (g(indices, half), g(indices, next));
                if va != vb && weld_id(indexed, corner, va, half) != weld_id(indexed, corner, vb, next) {
                    out.push(half as u32);
                    out.push(comp_id);
                }
            }
        }
    }
    true
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn sort_by_key(order: &mut [u32], keys: &[u32]) {
    let n = order.len();
    let mut gap = 1;
    while gap < n / 3 { gap = gap * 3 + 1; }
    while gap > 0 {
        for i in gap..n {
            let v = g(order, i);
            let kv = g(keys, v as usize);
            let mut j = i;
            while j >= gap && g(keys, g(order, j - gap) as usize) > kv {
                set(order, j, g(order, j - gap));
                j -= gap;
            }
            set(order, j, v);
        }
        gap /= 3;
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn closed_vol6(tris: &[usize], indices: &[u32], indexed: bool, corner: &[u32], vpos: &[[f64; 3]]) -> f64 {
    let vp = |slot: usize| vpos.get(weld_id(indexed, corner, g(indices, slot), slot) as usize).copied().unwrap_or([0.0; 3]);
    let o = vp(tris.first().copied().unwrap_or(0) * 3);
    let mut sum = 0.0f64;
    for &t in tris {
        let b = t * 3;
        sum += tetra_volume6(&vp(b), &vp(b + 1), &vp(b + 2), &o);
    }
    sum
}

#[inline]
fn next_slot(slot: usize) -> usize { if slot % 3 == 2 { slot - 2 } else { slot + 1 } }

#[inline]
fn weld_id(indexed: bool, corner: &[u32], v: u32, slot: usize) -> u32 {
    g(corner, if indexed { v as usize } else { slot })
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn edge_key(pts: &[[f32; 3]], indices: &[u32], slot: usize) -> f64 {
    let (a, b) = (gp(pts, g(indices, slot)), gp(pts, g(indices, next_slot(slot))));
    (a[0] as f64 + b[0] as f64) + (a[1] as f64 + b[1] as f64) * 0.5 + (a[2] as f64 + b[2] as f64) * 0.25
}

#[inline]
fn f32_sort_key(v: f32) -> u32 {
    let b = v.to_bits();
    if b & 0x8000_0000 != 0 { !b } else { b ^ 0x8000_0000 }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn close_pts(pa: [f32; 3], pb: [f32; 3]) -> bool {
    let mut dist_sq = 0.0f64;
    for k in 0..3 {
        let (a, b) = (pa[k], pb[k]);
        let diff = (a as f64 - b as f64).abs();
        if diff > MAX_AXIS_DIFF { return false; }
        let mag = a.abs().max(b.abs()).min(1024.0);
        let ulp = ((f32::from_bits(mag.to_bits() + 1) - mag) as f64).min(MAX_ULP_SLACK);
        let residual = (diff - ulp).max(0.0);
        dist_sq += residual * residual;
    }
    dist_sq <= BASE_TOL_SQ
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn uf_find(parent: &mut [u32], mut x: u32) -> u32 {
    while g(parent, x as usize) != x {
        let p = g(parent, x as usize);
        let gp_ = g(parent, p as usize);
        set(parent, x as usize, gp_);
        x = p;
    }
    x
}
