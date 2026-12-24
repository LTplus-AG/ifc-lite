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
//! ULP slack) via a compact 1D sweep.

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

struct Ctx<'a> {
    pts: &'a [[f32; 3]],
    indices: &'a [u32],
    indexed: bool,
    corner: &'a [u32],
    links: &'a [u32],
    vid_of: &'a FxHashMap<(i64, i64, i64), u32>,
    vpos: &'a [[f64; 3]],
}

#[inline(always)]
fn g(s: &[u32], i: usize) -> u32 { s.get(i).copied().unwrap_or(0) }

#[inline(always)]
fn set(s: &mut [u32], i: usize, v: u32) { if let Some(x) = s.get_mut(i) { *x = v; } }

#[inline(always)]
fn gp(pts: &[[f32; 3]], v: u32) -> [f32; 3] { pts.get(v as usize).copied().unwrap_or([0.0; 3]) }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn push_u32(v: &mut Vec<u32>, x: u32) { v.push(x); }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn push_usize(v: &mut Vec<usize>, x: usize) { v.push(x); }

#[cold]
#[inline(never)]
pub(super) fn record_open_seed(open_seeds: &mut Vec<u32>, first: bool, seed: u32, open_slot: u32) {
    if first { open_seeds.clear(); }
    push_u32(open_seeds, seed);
    push_u32(open_seeds, open_slot);
}

#[cold]
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(super) fn try_repair_open(
    mesh: &Mesh, indexed: bool, corner: &[u32],
    vid_of: &FxHashMap<(i64, i64, i64), u32>, vpos: &[[f64; 3]],
    edge_tris: &EdgeAdjacency, visited: &mut [bool], stack: &mut Vec<usize>,
    open_seeds: &[u32], closed_tris: &mut Vec<usize>,
    closed_spans: &mut Vec<ClosedSpan>, verdict: &mut OrientVerdict,
) {
    let Some(links) = edge_tris.dense_links() else { return; };
    let ctx = Ctx {
        pts: mesh.positions.as_chunks::<3>().0,
        indices: &mesh.indices, indexed, corner, links, vid_of, vpos,
    };

    let mut any_candidate = false;
    for pair in open_seeds.chunks_exact(2) {
        if edge_candidate(&ctx, pair[1] as usize) { any_candidate = true; break; }
    }
    if !any_candidate { return; }

    let n_comps = open_seeds.len() / 2;
    let mut any_still_open = (closed_spans.len() + n_comps) != verdict.components as usize;
    for s in closed_spans.iter() { if s.end - s.start <= 1 { any_still_open = true; } }

    visited.fill(false);
    let mut edge_slots = Vec::new();
    let mut meta = Vec::new();
    meta.resize(n_comps * 2, 0u32);
    let (uf, group_ok) = meta.split_at_mut(n_comps);

    for (c, pair) in open_seeds.chunks_exact(2).enumerate() {
        set(uf, c, c as u32);
        let slot_start = edge_slots.len();
        let ok = edge_candidate(&ctx, pair[1] as usize)
            && walk_slots(&ctx, visited, stack, pair[0] as usize, &mut edge_slots, c as u32);
        if ok && edge_slots.len() > slot_start {
            set(group_ok, c, 1);
        } else {
            edge_slots.truncate(slot_start);
            any_still_open = true;
        }
    }

    let n = edge_slots.len() / 2;
    if n < 2 { return; }

    let mut buf = Vec::new();
    buf.resize(n * 3, UNPAIRED_PARTNER);
    let (keys, rest) = buf.split_at_mut(n);
    let (order, partner) = rest.split_at_mut(n);
    for ei in 0..n {
        set(keys, ei, f32_sort_key(edge_key(&ctx, g(&edge_slots, ei * 2) as usize) as f32));
        set(order, ei, ei as u32);
    }
    sort_by_key(order, keys);
    if !sweep_pairs(&ctx, &edge_slots, keys, order, partner) { return; }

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

    let mut cleared = false;
    let mut merged_reduction = 0u32;
    for r in 0..n_comps {
        if uf_find(uf, r as u32) as usize != r { continue; }
        if g(group_ok, r) == 0 { any_still_open = true; continue; }
        if !cleared { visited.fill(false); cleared = true; }
        let span_start = closed_tris.len();
        let mut members = 0u32;
        for c in r..n_comps {
            if uf_find(uf, c as u32) as usize != r { continue; }
            walk_tris(ctx.links, visited, stack, g(open_seeds, c * 2) as usize, closed_tris);
            members += 1;
        }
        let group = &closed_tris[span_start..];
        if group.len() <= 1 {
            closed_tris.truncate(span_start);
            any_still_open = true;
            continue;
        }
        let vol6 = closed_vol6(&ctx, group);
        let authored = if vol6 == 0.0 { 0 } else if vol6 < 0.0 { -1 } else { 1 };
        closed_spans.push(ClosedSpan { start: span_start, end: closed_tris.len(), vol6, authored });
        merged_reduction += members - 1;
    }
    if !cleared { return; }
    verdict.components -= merged_reduction;
    if !any_still_open { verdict.all_closed = true; }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn sweep_pairs(ctx: &Ctx<'_>, edge_slots: &[u32], keys: &[u32], order: &[u32], partner: &mut [u32]) -> bool {
    let n = order.len();
    let mut work = 0usize;
    for a in 0..n {
        let iu = g(order, a) as usize;
        let si = g(edge_slots, iu * 2) as usize;
        let limit = f32_sort_key((edge_key(ctx, si) + KEY_TOL) as f32).saturating_add(2);
        let mut b = a + 1;
        while b < n {
            let ju = g(order, b) as usize;
            if g(keys, ju) > limit { break; }
            work += 1;
            if work > PAIR_WORK_BUDGET { return false; }
            let sj = g(edge_slots, ju * 2) as usize;
            if si / 3 != sj / 3 {
                let (a0, b0) = (g(ctx.indices, si), g(ctx.indices, next_slot(si)));
                let (a1, b1) = (g(ctx.indices, sj), g(ctx.indices, next_slot(sj)));
                if close_pts(&gp(ctx.pts, a0), &gp(ctx.pts, b1))
                    && close_pts(&gp(ctx.pts, b0), &gp(ctx.pts, a1))
                {
                    let pi = if g(partner, iu) == UNPAIRED_PARTNER { ju as u32 } else { AMBIGUOUS };
                    let pj = if g(partner, ju) == UNPAIRED_PARTNER { iu as u32 } else { AMBIGUOUS };
                    set(partner, iu, pi);
                    set(partner, ju, pj);
                }
            }
            b += 1;
        }
    }
    true
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn edge_candidate(ctx: &Ctx<'_>, slot: usize) -> bool {
    if g(ctx.links, slot) != UNPAIRED { return false; }
    let next = next_slot(slot);
    let (va, vb) = (g(ctx.indices, slot), g(ctx.indices, next));
    point_has_near_vertex(ctx, &gp(ctx.pts, va), weld_id(ctx, va, slot))
        || point_has_near_vertex(ctx, &gp(ctx.pts, vb), weld_id(ctx, vb, next))
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn point_has_near_vertex(ctx: &Ctx<'_>, p: &[f32; 3], my_vid: u32) -> bool {
    let mag_hi = (p[0].abs().max(p[1].abs()).max(p[2].abs()) + MAX_AXIS_DIFF_F32).min(1024.0);
    let tol = BASE_TOL + f32_ulp_capped(mag_hi);
    let ts = tol * WELD_SCALE;
    let mut lo = [0i64; 3];
    let mut hi = [0i64; 3];
    let mut cells = 1u64;
    for k in 0..3 {
        let ps = p[k] as f64 * WELD_SCALE;
        lo[k] = (ps - ts - 0.500_001).ceil() as i64;
        hi[k] = (ps + ts + 0.500_001).floor() as i64;
        cells = cells.saturating_mul((hi[k] - lo[k] + 1).max(0) as u64);
    }
    if (ctx.vpos.len() as u64) <= cells.saturating_mul(3) {
        let t = tol + 0.51e-5;
        for (vid, q) in ctx.vpos.iter().enumerate() {
            if vid as u32 != my_vid
                && (q[0] - p[0] as f64).abs() <= t
                && (q[1] - p[1] as f64).abs() <= t
                && (q[2] - p[2] as f64).abs() <= t
            {
                return true;
            }
        }
        return false;
    }
    if cells > 2048 { return true; }
    for gx in lo[0]..=hi[0] {
        for gy in lo[1]..=hi[1] {
            for gz in lo[2]..=hi[2] {
                if let Some(&vid) = ctx.vid_of.get(&(gx, gy, gz)) {
                    if vid != my_vid { return true; }
                }
            }
        }
    }
    false
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn visit_nb(links: &[u32], half: usize, visited: &mut [bool], stack: &mut Vec<usize>) -> u32 {
    let val = g(links, half);
    if val < NONMANIFOLD {
        let nb = (val & PAYLOAD_MASK) as usize / 3;
        if let Some(v) = visited.get_mut(nb) {
            if !*v { *v = true; push_usize(stack, nb); }
        }
    }
    val
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn push_open_edge(ctx: &Ctx<'_>, half: usize, next: usize, out: &mut Vec<u32>, comp_id: u32) {
    let (va, vb) = (g(ctx.indices, half), g(ctx.indices, next));
    if va != vb && weld_id(ctx, va, half) != weld_id(ctx, vb, next) {
        push_u32(out, half as u32);
        push_u32(out, comp_id);
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn walk_slots(
    ctx: &Ctx<'_>, visited: &mut [bool], stack: &mut Vec<usize>,
    seed: usize, out: &mut Vec<u32>, comp_id: u32,
) -> bool {
    stack.clear();
    push_usize(stack, seed);
    if let Some(v) = visited.get_mut(seed) { *v = true; }
    while let Some(t) = stack.pop() {
        let base = t * 3;
        for s in 0..3 {
            let half = base + s;
            let val = visit_nb(ctx.links, half, visited, stack);
            if val == NONMANIFOLD { return false; }
            if val == UNPAIRED {
                push_open_edge(ctx, half, if s == 2 { base } else { half + 1 }, out, comp_id);
            }
        }
    }
    true
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn walk_tris(links: &[u32], visited: &mut [bool], stack: &mut Vec<usize>, seed: usize, out: &mut Vec<usize>) {
    stack.clear();
    push_usize(stack, seed);
    if let Some(v) = visited.get_mut(seed) { *v = true; }
    while let Some(t) = stack.pop() {
        push_usize(out, t);
        for s in 0..3 { visit_nb(links, t * 3 + s, visited, stack); }
    }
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
fn vpos_at(ctx: &Ctx<'_>, slot: usize) -> [f64; 3] {
    ctx.vpos.get(weld_id(ctx, g(ctx.indices, slot), slot) as usize).copied().unwrap_or([0.0; 3])
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn closed_vol6(ctx: &Ctx<'_>, tris: &[usize]) -> f64 {
    let o = vpos_at(ctx, tris.first().copied().unwrap_or(0) * 3);
    let mut sum = 0.0f64;
    for &t in tris {
        let b = t * 3;
        sum += tetra_volume6(&vpos_at(ctx, b), &vpos_at(ctx, b + 1), &vpos_at(ctx, b + 2), &o);
    }
    sum
}

#[inline]
fn next_slot(slot: usize) -> usize { if slot % 3 == 2 { slot - 2 } else { slot + 1 } }

#[inline]
fn weld_id(ctx: &Ctx<'_>, v: u32, slot: usize) -> u32 {
    g(ctx.corner, if ctx.indexed { v as usize } else { slot })
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn edge_key(ctx: &Ctx<'_>, slot: usize) -> f64 {
    let (a, b) = (gp(ctx.pts, g(ctx.indices, slot)), gp(ctx.pts, g(ctx.indices, next_slot(slot))));
    (a[0] as f64 + b[0] as f64) + (a[1] as f64 + b[1] as f64) * 0.5 + (a[2] as f64 + b[2] as f64) * 0.25
}

#[inline]
fn f32_sort_key(v: f32) -> u32 {
    let b = v.to_bits();
    if b & 0x8000_0000 != 0 { !b } else { b ^ 0x8000_0000 }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn f32_ulp_capped(mag: f32) -> f64 {
    ((f32::from_bits(mag.to_bits() + 1) - mag) as f64).min(MAX_ULP_SLACK)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn close_pts(pa: &[f32; 3], pb: &[f32; 3]) -> bool {
    let mut dist_sq = 0.0f64;
    for k in 0..3 {
        let (a, b) = (pa[k], pb[k]);
        let diff = (a as f64 - b as f64).abs();
        if diff > MAX_AXIS_DIFF { return false; }
        let residual = (diff - f32_ulp_capped(a.abs().max(b.abs()).min(1024.0))).max(0.0);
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
