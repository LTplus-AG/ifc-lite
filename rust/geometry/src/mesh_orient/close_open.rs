// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY on the cold path when Stage 1 left at least one orientable,
//! consistently-wound open component under an exact weld. Each open component
//! carries one non-degenerate open slot from Stage 1; if neither endpoint has
//! another welded vertex within the conservative Stage-2 box in `vpos`, the
//! component rejects with zero link scans, zero BFS, and zero heap allocations.
//! Surviving candidates pair opposite boundary edges by endpoint distance
//! (`BASE_TOL` + capped f32 ULP slack).

use super::adjacency::{NONMANIFOLD, PAYLOAD_MASK, UNPAIRED};
use super::nesting::ClosedSpan;
use super::{OrientScratch, OrientVerdict};
use crate::kernel::signed_volume::tetra_volume6;
use crate::Mesh;

const BASE_TOL: f64 = 2.0e-5;
const BASE_TOL_SQ: f64 = BASE_TOL * BASE_TOL;
const MAX_ULP_SLACK: f64 = 6.2e-5;
const MAX_AXIS_DIFF_F32: f32 = 8.3e-5;
/// Conservative bound on `|vpos[a][k] - vpos[b][k]|` for distinct welded vertices
/// whose f32 endpoints satisfy `close_pts`: `BASE_TOL (20 µm) + MAX_ULP_SLACK (62 µm)
/// + 2 × 10 µm weld cell = 102 µm`.
const NEAR_VPOS_DIFF: f64 = 1.05e-4;

const UNPAIRED_PARTNER: u32 = u32::MAX;
const AMBIGUOUS: u32 = u32::MAX - 1;
const MAX_OPEN_EDGES: usize = 1024;

static ZERO_F32: [f32; 3] = [0.0; 3];
static ZERO_F64: [f64; 3] = [0.0; 3];

struct View<'a> {
    indices: &'a [u32],
    corner: &'a [u32],
    links: &'a [u32],
    vpos: &'a [[f64; 3]],
    indexed: bool,
}

#[inline(always)]
fn g(s: &[u32], i: usize) -> u32 { s.get(i).copied().unwrap_or(0) }

#[inline(always)]
fn set(s: &mut [u32], i: usize, v: u32) { if let Some(x) = s.get_mut(i) { *x = v; } }

#[inline(always)]
fn gp<'a>(pts: &'a [[f32; 3]], v: u32) -> &'a [f32; 3] { pts.get(v as usize).unwrap_or(&ZERO_F32) }

#[inline(always)]
fn next_slot(slot: usize) -> usize { if slot % 3 == 2 { slot - 2 } else { slot + 1 } }

#[inline(always)]
fn weld_id(v: &View<'_>, idx: u32, slot: usize) -> u32 {
    g(v.corner, if v.indexed { idx as usize } else { slot })
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn push_u32(v: &mut Vec<u32>, x: u32) { v.push(x); }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn push_usize(v: &mut Vec<usize>, x: usize) { v.push(x); }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn record_open_seed(open_seeds: &mut Vec<u32>, first: bool, seed: u32, open_slot: u32) {
    if first { open_seeds.clear(); }
    push_u32(open_seeds, seed);
    push_u32(open_seeds, open_slot);
}

#[cold]
#[inline(never)]
pub(super) fn try_repair_open(
    mesh: &Mesh, indexed: bool, scratch: &mut OrientScratch, verdict: &mut OrientVerdict,
) {
    let OrientScratch { vpos, corner, edge_tris, visited, stack, closed_tris, closed_spans, open_seeds, .. } = scratch;
    let Some(links) = edge_tris.dense_links() else { return; };
    let n_comps = open_seeds.len() / 2;
    if n_comps == 0 || n_comps > MAX_OPEN_EDGES { return; }

    let view = View { indices: &mesh.indices, corner, links, vpos, indexed };
    let mut first_ok = n_comps;
    for (c, pair) in open_seeds.chunks_exact(2).enumerate() {
        if edge_candidate(&view, pair[1] as usize) {
            first_ok = c;
            break;
        }
    }
    if first_ok == n_comps { return; }

    let mut any_still_open = (closed_spans.len() + n_comps) != verdict.components as usize;
    for s in closed_spans.iter() { if s.end - s.start <= 1 { any_still_open = true; } }

    visited.fill(false);
    // Single scratch Vec<u32>: [uf: n_comps | group_ok: n_comps | edge_slots: 2*n | partner: n]
    let edge_base = n_comps * 2;
    let mut work: Vec<u32> = Vec::new();
    work.resize(edge_base, 0u32);
    for c in 0..n_comps { set(&mut work, c, c as u32); }

    for (c, pair) in open_seeds.chunks_exact(2).enumerate() {
        let slot_start = work.len();
        let ok = c >= first_ok
            && (c == first_ok || edge_candidate(&view, pair[1] as usize))
            && walk_edges(&view, visited, stack, pair[0] as usize, c as u32, &mut work);
        if ok && work.len() > slot_start {
            set(&mut work, n_comps + c, 1);
        } else {
            work.truncate(slot_start);
            any_still_open = true;
        }
    }

    let n = (work.len() - edge_base) / 2;
    if !(2..=MAX_OPEN_EDGES).contains(&n) { return; }

    work.resize(edge_base + n * 3, UNPAIRED_PARTNER);
    let (meta, rest) = work.split_at_mut(edge_base);
    let (uf, group_ok) = meta.split_at_mut(n_comps);
    let (edge_slots, partner) = rest.split_at_mut(n * 2);

    pair_edges(mesh.positions.as_chunks::<3>().0, view.indices, edge_slots, partner);

    for ei in 0..n {
        let c = g(edge_slots, ei * 2 + 1);
        let p = g(partner, ei);
        if p < AMBIGUOUS && g(partner, p as usize) == ei as u32 {
            let (ra, rb) = (uf_find(uf, c), uf_find(uf, g(edge_slots, p as usize * 2 + 1)));
            if ra != rb {
                let (lo, hi) = if ra < rb { (ra, rb) } else { (rb, ra) };
                set(uf, hi as usize, lo);
            }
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
            walk_tris(links, visited, stack, g(open_seeds, c * 2) as usize, closed_tris);
            members += 1;
        }
        let group = &closed_tris[span_start..];
        if group.len() <= 1 {
            closed_tris.truncate(span_start);
            any_still_open = true;
            continue;
        }
        let vol6 = closed_vol6(&view, group);
        let authored = if vol6 == 0.0 { 0 } else if vol6 < 0.0 { -1 } else { 1 };
        closed_spans.push(ClosedSpan { start: span_start, end: closed_tris.len(), vol6, authored });
        merged_reduction += members - 1;
    }
    if !cleared { return; }
    verdict.components -= merged_reduction;
    if !any_still_open { verdict.all_closed = true; }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn edge_candidate(v: &View<'_>, slot: usize) -> bool {
    if g(v.links, slot) != UNPAIRED { return false; }
    let next = next_slot(slot);
    let a = weld_id(v, g(v.indices, slot), slot);
    let b = weld_id(v, g(v.indices, next), next);
    let (Some(&pa), Some(&pb)) = (v.vpos.get(a as usize), v.vpos.get(b as usize)) else { return false; };
    for (i, q) in v.vpos.iter().enumerate() {
        let id = i as u32;
        let x = q[0];
        if (x - pa[0]).abs() <= NEAR_VPOS_DIFF && id != a
            && (q[1] - pa[1]).abs() <= NEAR_VPOS_DIFF
            && (q[2] - pa[2]).abs() <= NEAR_VPOS_DIFF
        {
            return true;
        }
        if (x - pb[0]).abs() <= NEAR_VPOS_DIFF && id != b
            && (q[1] - pb[1]).abs() <= NEAR_VPOS_DIFF
            && (q[2] - pb[2]).abs() <= NEAR_VPOS_DIFF
        {
            return true;
        }
    }
    false
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn pair_edges(pts: &[[f32; 3]], indices: &[u32], edge_slots: &[u32], partner: &mut [u32]) {
    let n = partner.len();
    for a in 0..n {
        let si = g(edge_slots, a * 2) as usize;
        let (pa0, pb0) = (gp(pts, g(indices, si)), gp(pts, g(indices, next_slot(si))));
        for b in (a + 1)..n {
            let sj = g(edge_slots, b * 2) as usize;
            if si / 3 == sj / 3 { continue; }
            let pa1 = gp(pts, g(indices, sj));
            if (pa1[0] - pb0[0]).abs() > MAX_AXIS_DIFF_F32 { continue; }
            let pb1 = gp(pts, g(indices, next_slot(sj)));
            if close_pts(pa0, pb1) && close_pts(pb0, pa1) {
                let pa = if g(partner, a) == UNPAIRED_PARTNER { b as u32 } else { AMBIGUOUS };
                let pb = if g(partner, b) == UNPAIRED_PARTNER { a as u32 } else { AMBIGUOUS };
                set(partner, a, pa);
                set(partner, b, pb);
            }
        }
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn visit_nb(visited: &mut [bool], stack: &mut Vec<usize>, val: u32) {
    let nb = (val & PAYLOAD_MASK) as usize / 3;
    if let Some(v) = visited.get_mut(nb) {
        if !*v { *v = true; push_usize(stack, nb); }
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn walk_edges(
    v: &View<'_>, visited: &mut [bool], stack: &mut Vec<usize>,
    seed: usize, comp_id: u32, out: &mut Vec<u32>,
) -> bool {
    stack.clear();
    push_usize(stack, seed);
    if let Some(vis) = visited.get_mut(seed) { *vis = true; }
    while let Some(t) = stack.pop() {
        let base = t * 3;
        for half in base..base + 3 {
            let val = g(v.links, half);
            if val < NONMANIFOLD {
                visit_nb(visited, stack, val);
            } else if val == NONMANIFOLD {
                return false;
            } else {
                let next = next_slot(half);
                let (va, vb) = (g(v.indices, half), g(v.indices, next));
                if va != vb && weld_id(v, va, half) != weld_id(v, vb, next) {
                    push_u32(out, half as u32);
                    push_u32(out, comp_id);
                }
            }
        }
    }
    true
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn walk_tris(links: &[u32], visited: &mut [bool], stack: &mut Vec<usize>, seed: usize, out: &mut Vec<usize>) {
    stack.clear();
    push_usize(stack, seed);
    if let Some(vis) = visited.get_mut(seed) { *vis = true; }
    while let Some(t) = stack.pop() {
        push_usize(out, t);
        let base = t * 3;
        for half in base..base + 3 {
            let val = g(links, half);
            if val < NONMANIFOLD { visit_nb(visited, stack, val); }
        }
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn vpos_at<'a>(v: &View<'a>, slot: usize) -> &'a [f64; 3] {
    v.vpos.get(weld_id(v, g(v.indices, slot), slot) as usize).unwrap_or(&ZERO_F64)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn closed_vol6(v: &View<'_>, tris: &[usize]) -> f64 {
    let o = vpos_at(v, tris.first().copied().unwrap_or(0) * 3);
    let mut sum = 0.0f64;
    for &t in tris {
        let b = t * 3;
        sum += tetra_volume6(vpos_at(v, b), vpos_at(v, b + 1), vpos_at(v, b + 2), o);
    }
    sum
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn close_pts(pa: &[f32; 3], pb: &[f32; 3]) -> bool {
    let mut dist_sq = 0.0f64;
    for k in 0..3 {
        let (a, b) = (pa[k], pb[k]);
        let diff = (a as f64 - b as f64).abs();
        let mag = a.abs().max(b.abs()).min(1024.0);
        let ulp = ((f32::from_bits(mag.to_bits() + 1) - mag) as f64).min(MAX_ULP_SLACK);
        let r = (diff - ulp).max(0.0);
        dist_sq += r * r;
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
