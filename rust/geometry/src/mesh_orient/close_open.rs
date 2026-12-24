// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY on the cold path when Stage 1 left at least one orientable,
//! consistently-wound open component under an exact weld. Each open component
//! carries one non-degenerate open slot from Stage 1; small meshes (`<= 128`
//! vertices) scan `vpos` with a tight per-edge tolerance, larger meshes probe
//! the ball in Stage 1's `vid_of` map in O(1). Components without a nearby
//! welded vertex reject with zero link scans, zero BFS, and zero allocations.

use super::adjacency::{EdgeAdjacency, NONMANIFOLD, PAYLOAD_MASK, UNPAIRED};
use super::nesting::ClosedSpan;
use super::weld::WELD_SCALE;
use super::OrientVerdict;
use crate::kernel::signed_volume::tetra_volume6;
use crate::Mesh;
use rustc_hash::FxHashMap;

const BASE_TOL: f64 = 2.0e-5;
const BASE_TOL_SQ: f64 = BASE_TOL * BASE_TOL;
const BASE_TOL_GRID: f64 = BASE_TOL * WELD_SCALE;
const BASE_TOL_GRID_SQ: f64 = BASE_TOL_GRID * BASE_TOL_GRID;
const MAX_ULP_SLACK: f64 = 6.2e-5;
const MAX_AXIS_DIFF_F32: f32 = 8.3e-5;
/// Two 10 µm weld-grid half-cells (`2 * 5 µm` + rounding slack).
const TWO_HALF_CELLS: f64 = 1.05e-5;
const LINEAR_VPOS_MAX: usize = 128;

const UNPAIRED_PARTNER: u32 = u32::MAX;
const AMBIGUOUS: u32 = u32::MAX - 1;
const MAX_OPEN_EDGES: usize = 1024;
const WALK_TRIS_ONLY: u32 = u32::MAX;

static ZERO_F32: [f32; 3] = [0.0; 3];
static ZERO_F64: [f64; 3] = [0.0; 3];

struct View<'a> {
    pts: &'a [[f32; 3]],
    indices: &'a [u32],
    corner: &'a [u32],
    links: &'a [u32],
    vid_of: &'a FxHashMap<(i64, i64, i64), u32>,
    vpos: &'a [[f64; 3]],
    indexed: bool,
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn g(s: &[u32], i: usize) -> u32 { s.get(i).copied().unwrap_or(0) }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn set(s: &mut [u32], i: usize, v: u32) { if let Some(x) = s.get_mut(i) { *x = v; } }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn next_slot(slot: usize) -> usize { if slot % 3 == 2 { slot - 2 } else { slot + 1 } }

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn slot_pt<'a>(v: &View<'a>, slot: usize) -> &'a [f32; 3] {
    v.pts.get(g(v.indices, slot) as usize).unwrap_or(&ZERO_F32)
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn slot_vid(v: &View<'_>, slot: usize) -> u32 {
    let idx = if v.indexed { g(v.indices, slot) as usize } else { slot };
    g(v.corner, idx)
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
    let n_comps = open_seeds.len() / 2;
    if n_comps == 0 || n_comps > MAX_OPEN_EDGES { return; }

    let view = View {
        pts: mesh.positions.as_chunks::<3>().0,
        indices: &mesh.indices, corner, links, vid_of, vpos, indexed,
    };
    let mut first_ok = 0;
    while first_ok < n_comps && !edge_candidate(&view, g(open_seeds, first_ok * 2 + 1) as usize) {
        first_ok += 1;
    }
    if first_ok == n_comps { return; }

    let mut any_still_open = (closed_spans.len() + n_comps) != verdict.components as usize;
    for s in closed_spans.iter() { if s.end - s.start <= 1 { any_still_open = true; } }

    clear_visited(visited);
    // Single scratch Vec<u32>: [uf: n_comps | group_ok: n_comps | edge_slots: 2*n | partner: n]
    let edge_base = n_comps * 2;
    let mut work: Vec<u32> = Vec::new();
    resize_u32(&mut work, edge_base, 0);

    for c in 0..n_comps {
        set(&mut work, c, c as u32);
        let slot_start = work.len();
        let ok = c >= first_ok
            && (c == first_ok || edge_candidate(&view, g(open_seeds, c * 2 + 1) as usize))
            && walk_comp(&view, visited, stack, g(open_seeds, c * 2) as usize, c as u32, &mut work, closed_tris);
        if ok && work.len() > slot_start {
            set(&mut work, n_comps + c, 1);
        } else {
            work.truncate(slot_start);
            any_still_open = true;
        }
    }

    let n = (work.len() - edge_base) / 2;
    if !(2..=MAX_OPEN_EDGES).contains(&n) { return; }

    let partner_base = edge_base + n * 2;
    resize_u32(&mut work, partner_base + n, UNPAIRED_PARTNER);
    pair_edges(&view, &mut work, edge_base, partner_base, n);

    for ei in 0..n {
        let c = g(&work, edge_base + ei * 2 + 1);
        let p = g(&work, partner_base + ei);
        if p < AMBIGUOUS && g(&work, partner_base + p as usize) == ei as u32 {
            let c2 = g(&work, edge_base + p as usize * 2 + 1);
            let (ra, rb) = (uf_find(&mut work, c), uf_find(&mut work, c2));
            if ra != rb {
                let (lo, hi) = if ra < rb { (ra, rb) } else { (rb, ra) };
                set(&mut work, hi as usize, lo);
            }
        } else {
            set(&mut work, n_comps + c as usize, 0);
        }
    }
    for c in 0..n_comps {
        let r = uf_find(&mut work, c as u32) as usize;
        if g(&work, n_comps + c) == 0 { set(&mut work, n_comps + r, 0); }
    }

    let mut cleared = false;
    let mut merged_reduction = 0u32;
    for r in 0..n_comps {
        if uf_find(&mut work, r as u32) as usize != r { continue; }
        if g(&work, n_comps + r) == 0 { any_still_open = true; continue; }
        if !cleared { clear_visited(visited); cleared = true; }
        let span_start = closed_tris.len();
        let mut members = 0u32;
        for c in r..n_comps {
            if uf_find(&mut work, c as u32) as usize != r { continue; }
            walk_comp(&view, visited, stack, g(open_seeds, c * 2) as usize, WALK_TRIS_ONLY, &mut work, closed_tris);
            members += 1;
        }
        let group = closed_tris.get(span_start..).unwrap_or(&[]);
        if group.len() <= 1 {
            closed_tris.truncate(span_start);
            any_still_open = true;
            continue;
        }
        let vol6 = closed_vol6(&view, group);
        let authored = (vol6 > 0.0) as i8 - (vol6 < 0.0) as i8;
        closed_spans.push(ClosedSpan { start: span_start, end: closed_tris.len(), vol6, authored });
        merged_reduction += members - 1;
    }
    if cleared {
        verdict.components -= merged_reduction;
        if !any_still_open { verdict.all_closed = true; }
    }
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn ulp_capped(mag: f32) -> f64 {
    let m = mag.min(1024.0);
    ((f32::from_bits(m.to_bits() + 1) - m) as f64).min(MAX_ULP_SLACK)
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn near3(q: &[f64; 3], p: &[f64; 3], id: u32, skip: u32, tol: f64) -> bool {
    (q[0] - p[0]).abs() <= tol
        && id != skip
        && (q[1] - p[1]).abs() <= tol
        && (q[2] - p[2]).abs() <= tol
}

#[cfg_attr(not(target_arch = "wasm32"), inline(always))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cell_r2(g: i64, ps: f64, margin: f64) -> f64 {
    let r = ((g as f64 - ps).abs() - margin).max(0.0);
    r * r
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn axis_bounds(x: f32, out_ps: &mut f64, out_m: &mut f64, out_lo: &mut i64, out_hi: &mut i64) -> u64 {
    let m = 0.500_001 + ulp_capped(x.abs() + MAX_AXIS_DIFF_F32) * WELD_SCALE;
    let ps = x as f64 * WELD_SCALE;
    let d = BASE_TOL_GRID + m;
    *out_ps = ps;
    *out_m = m;
    *out_lo = (ps - d).ceil() as i64;
    *out_hi = (ps + d).floor() as i64;
    (*out_hi - *out_lo + 1).max(0) as u64
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn probe_slot(v: &View<'_>, slot: usize) -> bool {
    let p = slot_pt(v, slot);
    let my_vid = slot_vid(v, slot);
    let (mut ps, mut m, mut lo, mut hi) = ([0.0; 3], [0.0; 3], [0i64; 3], [0i64; 3]);
    let mut cells = 1u64;
    for k in 0..3 {
        cells = cells.saturating_mul(axis_bounds(p[k], &mut ps[k], &mut m[k], &mut lo[k], &mut hi[k]));
    }
    if cells > 2048 { return true; }
    let (mut gx, mut gy, mut gz) = (lo[0], lo[1], lo[2]);
    loop {
        if cell_r2(gx, ps[0], m[0]) + cell_r2(gy, ps[1], m[1]) + cell_r2(gz, ps[2], m[2]) <= BASE_TOL_GRID_SQ {
            if let Some(&vid) = v.vid_of.get(&(gx, gy, gz)) {
                if vid != my_vid { return true; }
            }
        }
        gz += 1;
        if gz > hi[2] {
            gz = lo[2];
            gy += 1;
            if gy > hi[1] {
                gy = lo[1];
                gx += 1;
                if gx > hi[0] { return false; }
            }
        }
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn edge_candidate(v: &View<'_>, slot: usize) -> bool {
    if g(v.links, slot) != UNPAIRED { return false; }
    let next = next_slot(slot);
    if v.vpos.len() <= LINEAR_VPOS_MAX {
        let (a, b) = (slot_vid(v, slot), slot_vid(v, next));
        let (Some(pa), Some(pb)) = (v.vpos.get(a as usize), v.vpos.get(b as usize)) else { return false; };
        let mag = pa[0].abs().max(pa[1].abs()).max(pa[2].abs())
            .max(pb[0].abs().max(pb[1].abs()).max(pb[2].abs())) as f32;
        let tol = BASE_TOL + ulp_capped(mag + MAX_AXIS_DIFF_F32) + TWO_HALF_CELLS;
        for (i, q) in v.vpos.iter().enumerate() {
            let id = i as u32;
            if near3(q, pa, id, a, tol) || near3(q, pb, id, b, tol) { return true; }
        }
        false
    } else {
        probe_slot(v, slot) || probe_slot(v, next)
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn pair_edges(v: &View<'_>, work: &mut [u32], edge_base: usize, partner_base: usize, n: usize) {
    for a in 0..n {
        let si = g(work, edge_base + a * 2) as usize;
        let (pa0, pb0) = (slot_pt(v, si), slot_pt(v, next_slot(si)));
        for b in (a + 1)..n {
            let sj = g(work, edge_base + b * 2) as usize;
            if si / 3 == sj / 3 { continue; }
            let pa1 = slot_pt(v, sj);
            if (pa1[0] - pb0[0]).abs() > MAX_AXIS_DIFF_F32 { continue; }
            let pb1 = slot_pt(v, next_slot(sj));
            if close_pts(pa0, pb1) && close_pts(pb0, pa1) {
                let pa = if g(work, partner_base + a) == UNPAIRED_PARTNER { b as u32 } else { AMBIGUOUS };
                let pb = if g(work, partner_base + b) == UNPAIRED_PARTNER { a as u32 } else { AMBIGUOUS };
                set(work, partner_base + a, pa);
                set(work, partner_base + b, pb);
            }
        }
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn walk_half(
    v: &View<'_>, visited: &mut [bool], stack: &mut Vec<usize>,
    half: usize, comp_id: u32, edges: &mut Vec<u32>,
) -> bool {
    let val = g(v.links, half);
    if val < NONMANIFOLD {
        let nb = (val & PAYLOAD_MASK) as usize / 3;
        if let Some(vis) = visited.get_mut(nb) {
            if !*vis { *vis = true; push_usize(stack, nb); }
        }
    } else if comp_id != WALK_TRIS_ONLY {
        if val == NONMANIFOLD { return false; }
        let next = next_slot(half);
        if g(v.indices, half) != g(v.indices, next) && slot_vid(v, half) != slot_vid(v, next) {
            push_u32(edges, half as u32);
            push_u32(edges, comp_id);
        }
    }
    true
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn walk_comp(
    v: &View<'_>, visited: &mut [bool], stack: &mut Vec<usize>,
    seed: usize, comp_id: u32, edges: &mut Vec<u32>, tris: &mut Vec<usize>,
) -> bool {
    stack.clear();
    push_usize(stack, seed);
    if let Some(vis) = visited.get_mut(seed) { *vis = true; }
    while let Some(t) = stack.pop() {
        if comp_id == WALK_TRIS_ONLY { push_usize(tris, t); }
        let base = t * 3;
        for half in base..base + 3 {
            if !walk_half(v, visited, stack, half, comp_id, edges) { return false; }
        }
    }
    true
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn vpos_at<'a>(v: &View<'a>, slot: usize) -> &'a [f64; 3] {
    v.vpos.get(slot_vid(v, slot) as usize).unwrap_or(&ZERO_F64)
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
fn axis_res_sq(a: f32, b: f32) -> f64 {
    let r = ((a as f64 - b as f64).abs() - ulp_capped(a.abs().max(b.abs()))).max(0.0);
    r * r
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn close_pts(pa: &[f32; 3], pb: &[f32; 3]) -> bool {
    axis_res_sq(pa[0], pb[0]) + axis_res_sq(pa[1], pb[1]) + axis_res_sq(pa[2], pb[2]) <= BASE_TOL_SQ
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
