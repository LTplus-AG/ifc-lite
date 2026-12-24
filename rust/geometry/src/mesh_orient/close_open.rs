// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY on the cold path when Stage 1 left at least one orientable open
//! component under an exact weld. Each open component carries one non-degenerate
//! open slot from Stage 1; small/medium meshes (`<= 384` vertices) scan `vpos`
//! with a tight per-edge tolerance, larger meshes probe the ball in Stage 1's
//! `vid_of` map with hoisted axis residuals. Components without a nearby welded
//! vertex reject with zero link scans, zero BFS, and zero allocations.
//!
//! When candidate seams exist, Stage 2 restores each component's internal
//! Stage-1 orientation via `SAME_DIR_BIT`, pairs open edges via an `O(n log n)`
//! x-sweep (supporting both anti-parallel and reversed parallel seams), checks
//! global orientability with a parity Union-Find, rejects near-zero cancelling
//! joins, and restores untouched `flip = false` on any component that stays open.

use super::adjacency::{EdgeAdjacency, NONMANIFOLD, PAYLOAD_MASK, SAME_DIR_BIT};
use super::close_open_match::{
    build_all_edge_grid, edge_candidate, g, group_has_nonmanifold_edge, next_slot, pair_edges,
    set, slot_vid, vpos_at, View, AMBIGUOUS, PARTNER_MASK, SEAM_SAME_DIR, UNPAIRED_PARTNER,
    WORK_LIMIT_MIN, WORK_LIMIT_PER_EDGE,
};
use super::nesting::ClosedSpan;
use super::OrientVerdict;
use crate::kernel::signed_volume::tetra_volume6;
use crate::Mesh;
use rustc_hash::FxHashMap;

const MAX_OPEN_EDGES: usize = 1 << 20;
/// Reject Stage-2 groups whose signed volume cancels to <=0.1% of abs tetra sum
/// (e.g. an outward and an inward touching cube accidentally bridged at a face).
const CANCEL_VOL_RATIO: f64 = 1.0e-3;

const ST_UNWALKED: u32 = 0;
const ST_REJECTED: u32 = 1;
const ST_CANDIDATE: u32 = 2;

const WALK_EMIT: u32 = u32::MAX;
const WALK_EMIT_FLIP: u32 = u32::MAX - 1;
const WALK_RESET: u32 = u32::MAX - 2;

pub(super) struct RepairCtx<'a> {
    pub mesh: &'a Mesh,
    pub indexed: bool,
    pub corner: &'a [u32],
    pub vid_of: &'a FxHashMap<(i64, i64, i64), u32>,
    pub vpos: &'a [[f64; 3]],
    pub edge_tris: &'a EdgeAdjacency,
    pub flip: &'a mut [bool],
    pub visited: &'a mut [bool],
    pub stack: &'a mut Vec<usize>,
    pub open_seeds: &'a [u32],
    pub closed_tris: &'a mut Vec<usize>,
    pub closed_spans: &'a mut Vec<ClosedSpan>,
    pub verdict: &'a mut OrientVerdict,
}

struct WalkBufs<'a> {
    flip: &'a mut [bool],
    visited: &'a mut [bool],
    stack: &'a mut Vec<usize>,
    edges: &'a mut Vec<u32>,
    tris: &'a mut Vec<usize>,
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn push_u32(v: &mut Vec<u32>, x: u32) { v.push(x); }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn push_usize(v: &mut Vec<usize>, x: usize) { v.push(x); }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn resize_u32(v: &mut Vec<u32>, len: usize, val: u32) { v.resize(len, val); }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn clear_visited(v: &mut [bool]) { v.fill(false); }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn set_flip(flip: &mut [bool], i: usize, v: bool) { if let Some(f) = flip.get_mut(i) { *f = v; } }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn record_open_seed(open_seeds: &mut Vec<u32>, first: bool, seed: u32, open_slot: u32) {
    if first { open_seeds.clear(); }
    push_u32(open_seeds, seed);
    push_u32(open_seeds, open_slot);
}

#[cold]
#[inline(never)]
pub(super) fn try_repair_open(ctx: &mut RepairCtx<'_>) {
    let Some(links) = ctx.edge_tris.dense_links() else { return; };
    let n_comps = ctx.open_seeds.len() / 2;
    if n_comps == 0 || n_comps > MAX_OPEN_EDGES { return; }

    let view = View {
        pts: ctx.mesh.positions.as_chunks::<3>().0,
        indices: &ctx.mesh.indices,
        corner: ctx.corner, links, vid_of: ctx.vid_of, vpos: ctx.vpos, indexed: ctx.indexed,
    };
    let mut first_ok = 0;
    while first_ok < n_comps && !edge_candidate(&view, g(ctx.open_seeds, first_ok * 2 + 1) as usize) {
        first_ok += 1;
    }
    if first_ok == n_comps { return; }

    let mut any_still_open = (ctx.closed_spans.len() + n_comps) != ctx.verdict.components as usize;
    for s in ctx.closed_spans.iter() { if s.end - s.start <= 1 { any_still_open = true; } }

    clear_visited(ctx.visited);
    // Single scratch Vec<u32>: [uf_parent_parity: n_comps | state: n_comps | edge_slots: 2*n | partner: n]
    let edge_base = n_comps * 2;
    let mut work: Vec<u32> = Vec::new();
    resize_u32(&mut work, edge_base, ST_UNWALKED);

    for c in 0..n_comps {
        set(&mut work, c, c as u32);
        let slot_start = work.len();
        let should_walk = c >= first_ok
            && (c == first_ok || edge_candidate(&view, g(ctx.open_seeds, c * 2 + 1) as usize));
        if !should_walk {
            any_still_open = true;
            continue;
        }
        let mut bufs = WalkBufs {
            flip: ctx.flip, visited: ctx.visited, stack: ctx.stack, edges: &mut work, tris: ctx.closed_tris,
        };
        let ok = walk_comp(&view, &mut bufs, g(ctx.open_seeds, c * 2) as usize, c as u32);
        if ok && work.len() > slot_start {
            set(&mut work, n_comps + c, ST_CANDIDATE);
        } else {
            work.truncate(slot_start);
            set(&mut work, n_comps + c, ST_REJECTED);
            any_still_open = true;
        }
    }

    let n = (work.len() - edge_base) / 2;
    let paired_ok = if (2..=MAX_OPEN_EDGES).contains(&n) {
        let partner_base = edge_base + n * 2;
        resize_u32(&mut work, partner_base + n, UNPAIRED_PARTNER);
        if pair_edges(&view, ctx.flip, &mut work, edge_base, partner_base, n) {
            union_paired_seams(&mut work, n_comps, edge_base, partner_base, n);
            true
        } else {
            false
        }
    } else {
        false
    };
    if !paired_ok {
        for c in 0..n_comps {
            if g(&work, n_comps + c) == ST_CANDIDATE { set(&mut work, n_comps + c, ST_REJECTED); }
        }
        any_still_open = true;
    }

    emit_or_reset(&view, ctx, &mut work, n_comps, any_still_open);
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn union_paired_seams(work: &mut [u32], n_comps: usize, edge_base: usize, partner_base: usize, n: usize) {
    for ei in 0..n {
        let c = g(work, edge_base + ei * 2 + 1);
        let p_raw = g(work, partner_base + ei);
        let p = p_raw & PARTNER_MASK;
        let seam_same = (p_raw & SEAM_SAME_DIR) != 0;
        if p < AMBIGUOUS && (g(work, partner_base + p as usize) & PARTNER_MASK) == ei as u32 {
            let c2 = g(work, edge_base + p as usize * 2 + 1);
            let (ra, fa) = uf_find(work, c);
            let (rb, fb) = uf_find(work, c2);
            let req = fa ^ fb ^ seam_same;
            if ra != rb {
                set(work, rb as usize, ra | if req { SEAM_SAME_DIR } else { 0 });
            } else if req {
                set(work, n_comps + ra as usize, ST_REJECTED);
            }
        } else {
            set(work, n_comps + c as usize, ST_REJECTED);
        }
    }
    for c in 0..n_comps {
        if g(work, n_comps + c) != ST_CANDIDATE {
            let (r, _) = uf_find(work, c as u32);
            if g(work, n_comps + r as usize) == ST_CANDIDATE {
                set(work, n_comps + r as usize, ST_REJECTED);
            }
        }
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn emit_or_reset(
    view: &View<'_>, ctx: &mut RepairCtx<'_>, work: &mut Vec<u32>,
    n_comps: usize, mut any_still_open: bool,
) {
    clear_visited(ctx.visited);
    // Group candidate components by Union-Find root once (`O(n_comps log n_comps)`).
    let mut grouped: Vec<u64> = Vec::new();
    for c in 0..n_comps {
        let (r, comp_flip) = uf_find(work, c as u32);
        if g(work, n_comps + r as usize) == ST_CANDIDATE {
            grouped.push(((r as u64) << 32) | ((c as u64) << 1) | u64::from(comp_flip));
        } else {
            any_still_open = true;
        }
    }
    grouped.sort_unstable();

    let mut all_edge_grid: Option<Vec<u64>> = None;
    let mut nm_budget = view.indices.len().saturating_mul(WORK_LIMIT_PER_EDGE).max(WORK_LIMIT_MIN);
    let mut accepted_any = false;
    let mut merged_reduction = 0u32;
    let mut gi = 0usize;
    while gi < grouped.len() {
        let root = grouped.get(gi).copied().unwrap_or(0) >> 32;
        let start = gi;
        while gi < grouped.len() && (grouped.get(gi).copied().unwrap_or(0) >> 32) == root {
            gi += 1;
        }
        let span_start = ctx.closed_tris.len();
        let members = (gi - start) as u32;
        for &entry in grouped.get(start..gi).unwrap_or(&[]) {
            let c = ((entry & 0xFFFF_FFFF) >> 1) as usize;
            let mode = if (entry & 1) != 0 { WALK_EMIT_FLIP } else { WALK_EMIT };
            let mut bufs = WalkBufs {
                flip: ctx.flip, visited: ctx.visited, stack: ctx.stack, edges: work, tris: ctx.closed_tris,
            };
            walk_comp(view, &mut bufs, g(ctx.open_seeds, c * 2) as usize, mode);
        }
        let group = ctx.closed_tris.get(span_start..).unwrap_or(&[]);
        let (vol6, abs_sum) = closed_vol6_and_abs(view, group, ctx.flip);
        let rejected = group.len() <= 1 || vol6.abs() <= CANCEL_VOL_RATIO * abs_sum || {
            let grid = all_edge_grid.get_or_insert_with(|| build_all_edge_grid(view));
            group_has_nonmanifold_edge(view, grid, group, &mut nm_budget)
        };
        if rejected {
            for &t in group { set_flip(ctx.flip, t, false); }
            ctx.closed_tris.truncate(span_start);
            any_still_open = true;
            continue;
        }
        ctx.closed_spans.push(ClosedSpan::new(span_start, group, ctx.flip, vol6));
        merged_reduction += members - 1;
        accepted_any = true;
    }

    // Restore untouched `flip = false` for every walked component whose group stayed open.
    for c in 0..n_comps {
        if g(work, n_comps + c) == ST_UNWALKED { continue; }
        let r = uf_find(work, c as u32).0 as usize;
        if g(work, n_comps + r) == ST_CANDIDATE { continue; }
        let mut bufs = WalkBufs {
            flip: ctx.flip, visited: ctx.visited, stack: ctx.stack, edges: work, tris: ctx.closed_tris,
        };
        walk_comp(view, &mut bufs, g(ctx.open_seeds, c * 2) as usize, WALK_RESET);
    }

    if accepted_any {
        ctx.verdict.components -= merged_reduction;
        if !any_still_open { ctx.verdict.all_closed = true; }
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn walk_comp(v: &View<'_>, out: &mut WalkBufs<'_>, seed: usize, mode: u32) -> bool {
    out.stack.clear();
    push_usize(out.stack, seed);
    if let Some(vis) = out.visited.get_mut(seed) { *vis = true; }
    if mode < WALK_RESET { set_flip(out.flip, seed, false); }
    while let Some(t) = out.stack.pop() {
        let cur_flip = out.flip.get(t).copied().unwrap_or(false);
        if mode == WALK_EMIT {
            push_usize(out.tris, t);
        } else if mode == WALK_EMIT_FLIP {
            set_flip(out.flip, t, !cur_flip);
            push_usize(out.tris, t);
        } else if mode == WALK_RESET {
            set_flip(out.flip, t, false);
        }
        let base = t * 3;
        for half in base..base + 3 {
            let val = g(v.links, half);
            if val < NONMANIFOLD {
                let nb = (val & PAYLOAD_MASK) as usize / 3;
                if let Some(vis) = out.visited.get_mut(nb) {
                    if !*vis {
                        *vis = true;
                        if mode < WALK_RESET {
                            set_flip(out.flip, nb, cur_flip ^ ((val & SAME_DIR_BIT) != 0));
                        }
                        push_usize(out.stack, nb);
                    }
                }
            } else if mode < WALK_RESET {
                if val == NONMANIFOLD { return false; }
                let next = next_slot(half);
                if g(v.indices, half) != g(v.indices, next) && slot_vid(v, half) != slot_vid(v, next) {
                    push_u32(out.edges, half as u32);
                    push_u32(out.edges, mode);
                }
            }
        }
    }
    true
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn closed_vol6_and_abs(v: &View<'_>, tris: &[usize], flip: &[bool]) -> (f64, f64) {
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for &t in tris {
        let b = t * 3;
        for s in b..b + 3 {
            let p = vpos_at(v, s);
            for k in 0..3 { lo[k] = lo[k].min(p[k]); hi[k] = hi[k].max(p[k]); }
        }
    }
    let o = [0.5 * (lo[0] + hi[0]), 0.5 * (lo[1] + hi[1]), 0.5 * (lo[2] + hi[2])];
    let (mut sum, mut abs_sum) = (0.0f64, 0.0f64);
    for &t in tris {
        let b = t * 3;
        let (p0, p1, p2) = if flip.get(t).copied().unwrap_or(false) {
            (vpos_at(v, b), vpos_at(v, b + 2), vpos_at(v, b + 1))
        } else {
            (vpos_at(v, b), vpos_at(v, b + 1), vpos_at(v, b + 2))
        };
        let tv = tetra_volume6(p0, p1, p2, &o);
        sum += tv;
        abs_sum += tv.abs();
    }
    (sum, abs_sum)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn uf_find(parent: &mut [u32], start: u32) -> (u32, bool) {
    let (mut x, mut total) = (start, false);
    loop {
        let p = g(parent, x as usize);
        let next = p & PARTNER_MASK;
        if next == x { break; }
        total ^= (p & SEAM_SAME_DIR) != 0;
        x = next;
    }
    let root = x;
    let (mut cur, mut acc) = (start, total);
    while cur != root {
        let p = g(parent, cur as usize);
        let next = p & PARTNER_MASK;
        let edge_flip = (p & SEAM_SAME_DIR) != 0;
        set(parent, cur as usize, root | if acc { SEAM_SAME_DIR } else { 0 });
        acc ^= edge_flip;
        cur = next;
    }
    (root, total)
}
