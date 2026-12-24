// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY on the cold path when Stage 1 left at least one orientable,
//! consistently-wound open component under an exact weld. Single-component open
//! surfaces reject in one zero-allocation 16-slot SIMD OR-scan checking the
//! first boundary edge's 3-axis window; multi-component walks break immediately
//! on non-manifold edges; surviving candidates pair opposite boundary edges by
//! endpoint distance (`BASE_TOL` + capped f32 ULP slack) via a 1D heapsort sweep.

use super::adjacency::{EdgeAdjacency, NONMANIFOLD, PAYLOAD_MASK, UNPAIRED};
use super::nesting::ClosedSpan;
use super::OrientVerdict;
use crate::kernel::signed_volume::tetra_volume6;
use crate::Mesh;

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
    mesh: &Mesh, indexed: bool, corner: &[u32], vpos: &[[f64; 3]],
    edge_tris: &EdgeAdjacency, visited: &mut [bool], stack: &mut Vec<usize>,
    flip: &[bool], open_seeds: &[u32], closed_tris: &mut Vec<usize>,
    closed_spans: &mut Vec<ClosedSpan>, verdict: &mut OrientVerdict,
) {
    let Some(links) = edge_tris.dense_links() else { return; };
    let pts = mesh.positions.as_chunks::<3>().0;
    let indices = &mesh.indices;
    if verdict.components == 1 && !single_dense_may_close(pts, indices, indexed, corner, links) {
        return;
    }

    let n_comps = open_seeds.len();
    let mut any_still_open = (closed_spans.len() + n_comps) != verdict.components as usize
        || closed_spans.iter().any(|s| s.end - s.start <= 1);

    visited.fill(false);
    let mut edge_slots: Vec<u32> = Vec::new();
    let mut meta: Vec<u32> = vec![0; n_comps * 2];
    let (uf, group_ok) = meta.split_at_mut(n_comps);
    let mut valid_comps = 0usize;

    for (c, &seed) in open_seeds.iter().enumerate() {
        set(uf, c, c as u32);
        let slot_start = edge_slots.len();
        let ok = walk_comp(links, indices, indexed, corner, visited, stack, seed as usize, Some((&mut edge_slots, c as u32)), None);
        if ok && edge_slots.len() > slot_start {
            set(group_ok, c, 1);
            valid_comps += 1;
        } else {
            edge_slots.truncate(slot_start);
            any_still_open = true;
        }
    }

    let n = edge_slots.len() / 2;
    if n < 2 { return; }
    if valid_comps == 1 && n_comps > 1 {
        let first = g(&edge_slots, 0) as usize;
        let b0 = gp(pts, g(indices, next_slot(first)));
        let mut matches = 0u32;
        for ei in 1..n {
            let slot = g(&edge_slots, ei * 2) as usize;
            let pa = gp(pts, g(indices, slot));
            if close_box(pa, b0) && slots_match(pts, indices, first, slot) {
                matches += 1;
                if matches > 1 { return; }
            }
        }
        if matches != 1 { return; }
    }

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
            if slots_match(pts, indices, si, g(&edge_slots, ju * 2) as usize) {
                let pi = if g(partner, iu) == UNPAIRED_PARTNER { ju as u32 } else { AMBIGUOUS };
                let pj = if g(partner, ju) == UNPAIRED_PARTNER { iu as u32 } else { AMBIGUOUS };
                set(partner, iu, pi);
                set(partner, ju, pj);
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
    let mut any_closed = false;
    for c in 0..n_comps {
        let r = uf_find(uf, c as u32) as usize;
        if g(group_ok, c) == 0 { set(group_ok, r, 0); }
    }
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
            walk_comp(links, indices, indexed, corner, visited, stack, g(open_seeds, c) as usize, None, Some(closed_tris));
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

/// Non-`#[cold]` fast prefilter for a single open component on `Storage::Dense`.
#[inline(never)]
fn single_dense_may_close(
    pts: &[[f32; 3]], indices: &[u32], indexed: bool, corner: &[u32], links: &[u32],
) -> bool {
    let (mut first, mut b0, mut matches) = (usize::MAX, [0.0f32; 3], 0u32);
    let (chunks, tail) = links.as_chunks::<16>();
    for (bi, block) in chunks.iter().enumerate() {
        let mut mask = 0u32;
        for &v in block { mask |= v; }
        if (mask as i32) >= 0 { continue; }
        if !scan_block(pts, indices, indexed, corner, block, bi * 16, &mut first, &mut b0, &mut matches) {
            return false;
        }
    }
    if !tail.is_empty()
        && !scan_block(pts, indices, indexed, corner, tail, chunks.len() * 16, &mut first, &mut b0, &mut matches)
    {
        return false;
    }
    matches == 1
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
#[allow(clippy::too_many_arguments)]
fn scan_block(
    pts: &[[f32; 3]], indices: &[u32], indexed: bool, corner: &[u32],
    block: &[u32], base: usize, first: &mut usize, b0: &mut [f32; 3], matches: &mut u32,
) -> bool {
    for (k, &val) in block.iter().enumerate() {
        if (val as i32) >= 0 { continue; }
        if val != UNPAIRED { return false; }
        let slot = base + k;
        if *first == usize::MAX {
            let next = next_slot(slot);
            let (va, vb) = (g(indices, slot), g(indices, next));
            if va != vb && weld_id(indexed, corner, va, slot) != weld_id(indexed, corner, vb, next) {
                *first = slot;
                *b0 = gp(pts, vb);
            }
        } else if close_box(gp(pts, g(indices, slot)), *b0) {
            let next = next_slot(slot);
            let (va, vb) = (g(indices, slot), g(indices, next));
            if va != vb && weld_id(indexed, corner, va, slot) != weld_id(indexed, corner, vb, next)
                && slots_match(pts, indices, *first, slot)
            {
                *matches += 1;
                if *matches > 1 { return false; }
            }
        }
    }
    true
}

#[inline(always)]
fn close_box(a: [f32; 3], b: [f32; 3]) -> bool {
    (a[0] - b[0]).abs() <= MAX_AXIS_DIFF_F32
        && (a[1] - b[1]).abs() <= MAX_AXIS_DIFF_F32
        && (a[2] - b[2]).abs() <= MAX_AXIS_DIFF_F32
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn sort_by_key(order: &mut [u32], keys: &[u32]) {
    let (mut start, mut end) = (order.len() / 2, order.len());
    while end > 1 {
        if start > 0 { start -= 1; } else { end -= 1; order.swap(end, 0); }
        let mut root = start;
        while root * 2 + 1 < end {
            let mut c = root * 2 + 1;
            if c + 1 < end && g(keys, g(order, c) as usize) < g(keys, g(order, c + 1) as usize) { c += 1; }
            if g(keys, g(order, root) as usize) < g(keys, g(order, c) as usize) {
                order.swap(root, c);
                root = c;
            } else {
                break;
            }
        }
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn closed_vol6(tris: &[usize], indices: &[u32], indexed: bool, corner: &[u32], vpos: &[[f64; 3]]) -> f64 {
    let vp = |slot: usize| vpos.get(weld_id(indexed, corner, g(indices, slot), slot) as usize).copied().unwrap_or([0.0; 3]);
    let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
    for &t in tris {
        for s in 0..3 {
            let p = vp(t * 3 + s);
            for k in 0..3 { lo[k] = lo[k].min(p[k]); hi[k] = hi[k].max(p[k]); }
        }
    }
    let o = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5, (lo[2] + hi[2]) * 0.5];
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
fn slots_match(pts: &[[f32; 3]], indices: &[u32], si: usize, sj: usize) -> bool {
    if si / 3 == sj / 3 { return false; }
    let (a0, b0) = (g(indices, si), g(indices, next_slot(si)));
    let (a1, b1) = (g(indices, sj), g(indices, next_slot(sj)));
    close_pts(gp(pts, a0), gp(pts, b1)) && close_pts(gp(pts, b0), gp(pts, a1))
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
