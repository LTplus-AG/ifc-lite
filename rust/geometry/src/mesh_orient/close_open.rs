// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY on the cold path when Stage 1 left at least one consistently-wound,
//! orientable open component under an exact weld (zero Stage-1 hot-loop edits).
//! Single-component open surfaces reject in one zero-allocation linear scan over
//! Stage 1's dense link table with a 3-axis prefilter; surviving candidates pair
//! opposite boundary edges by endpoint distance (`BASE_TOL` + capped per-axis
//! f32 ULP slack) via a 1D sweep.

use super::adjacency::{EdgeAdjacency, NONMANIFOLD, PAYLOAD_MASK, UNPAIRED};
use super::nesting::ClosedSpan;
use crate::kernel::signed_volume::tetra_volume6;
use crate::Mesh;

const BASE_TOL: f64 = 2.0e-5;
const BASE_TOL_SQ: f64 = BASE_TOL * BASE_TOL;
const MAX_ULP_SLACK: f64 = 6.2e-5;
const MAX_AXIS_DIFF: f64 = BASE_TOL + MAX_ULP_SLACK;
const MAX_AXIS_DIFF_F32: f32 = 8.3e-5;
/// Projection weights `(1.0, 0.5, 0.25)` sum to 1.75; summed endpoints double
/// to 3.5 * MAX_AXIS_DIFF (+ rounding margin).
const KEY_TOL: f64 = 3.51 * MAX_AXIS_DIFF;

const UNPAIRED_PARTNER: u32 = u32::MAX;
const AMBIGUOUS: u32 = u32::MAX - 1;
const PAIR_WORK_BUDGET: usize = 16_384;

#[cold]
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(super) fn try_close_open(
    mesh: &Mesh,
    indexed: bool,
    corner: &[u32],
    vpos: &[[f64; 3]],
    edge_tris: &EdgeAdjacency,
    visited: &mut [bool],
    stack: &mut Vec<usize>,
    flip: &[bool],
    total_components: u32,
    open_seed0: u32,
    extra_seeds: &[u32],
    closed_tris: &mut Vec<usize>,
    closed_spans: &mut Vec<ClosedSpan>,
) -> (u32, bool) {
    let (pos, indices) = (&mesh.positions, &mesh.indices);
    if let Some(links) = edge_tris.dense_links().filter(|_| total_components == 1) {
        return (0, !try_single_dense(pos, indices, indexed, corner, vpos, links, flip, closed_tris, closed_spans));
    }

    let n_comps = 1 + extra_seeds.len();
    let seed_of = |c: usize| if c == 0 { open_seed0 } else { extra_seeds[c - 1] } as usize;
    visited.fill(false);

    let mut slots: Vec<u32> = Vec::new();
    let mut edge_comps: Vec<u32> = Vec::new();
    let mut group_ok: Vec<u32> = Vec::new();
    let mut valid_comps = 0usize;
    let mut any_still_open = false;

    for c in 0..n_comps {
        let start = slots.len();
        let ok = walk_comp(pos, indices, indexed, corner, edge_tris, visited, stack, seed_of(c), Some(&mut slots), None);
        if ok && slots.len() > start {
            group_ok.push(1);
            if n_comps > 1 {
                for _ in start..slots.len() { edge_comps.push(c as u32); }
            }
            valid_comps += 1;
        } else {
            slots.truncate(start);
            group_ok.push(0);
            any_still_open = true;
        }
    }
    if slots.len() < 2 || (valid_comps == 1 && !first_slot_has_unique_partner(pos, indices, &slots)) {
        return (0, true);
    }

    let Some(partner) = pair_slots_sweep(pos, indices, &slots) else {
        return (0, true);
    };
    let mut uf: Vec<u32> = Vec::new();
    for c in 0..n_comps { uf.push(c as u32); }
    for (ei, &p) in partner.iter().enumerate() {
        let c = if n_comps == 1 { 0 } else { edge_comps[ei] };
        if p < AMBIGUOUS && partner[p as usize] == ei as u32 {
            if n_comps > 1 {
                let (ra, rb) = (uf_find(&mut uf, c), uf_find(&mut uf, edge_comps[p as usize]));
                if ra < rb { uf[rb as usize] = ra; } else if rb < ra { uf[ra as usize] = rb; }
            }
        } else {
            group_ok[c as usize] = 0;
        }
    }
    let mut any_closed = false;
    for c in 0..n_comps {
        let r = uf_find(&mut uf, c as u32) as usize;
        if group_ok[c] == 0 { group_ok[r] = 0; }
    }
    for r in 0..n_comps {
        if uf_find(&mut uf, r as u32) as usize == r && group_ok[r] != 0 { any_closed = true; }
    }
    if !any_closed {
        return (0, true);
    }

    let mut merged_reduction = 0u32;
    visited.fill(false);
    for r in 0..n_comps {
        if uf_find(&mut uf, r as u32) as usize != r { continue; }
        if group_ok[r] == 0 { any_still_open = true; continue; }
        let span_start = closed_tris.len();
        let mut members = 0u32;
        for c in r..n_comps {
            if uf_find(&mut uf, c as u32) as usize == r {
                walk_comp(pos, indices, indexed, corner, edge_tris, visited, stack, seed_of(c), None, Some(closed_tris));
                members += 1;
            }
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
    (merged_reduction, any_still_open)
}

#[cold]
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn try_single_dense(
    pos: &[f32], indices: &[u32], indexed: bool, corner: &[u32], vpos: &[[f64; 3]],
    links: &[u32], flip: &[bool], closed_tris: &mut Vec<usize>, closed_spans: &mut Vec<ClosedSpan>,
) -> bool {
    let (mut first, mut b0, mut count, mut matches) = (u32::MAX, [0.0f32; 3], 0usize, 0u32);
    for (slot, &val) in links.iter().enumerate() {
        if val < NONMANIFOLD { continue; }
        if val == NONMANIFOLD { return false; }
        let (va, vb) = (indices[slot], indices[next_slot(slot)]);
        if weld_id(indexed, corner, va, slot) == weld_id(indexed, corner, vb, next_slot(slot)) { continue; }
        count += 1;
        if first == u32::MAX {
            first = slot as u32;
            let ib = vb as usize * 3;
            b0 = [pos[ib], pos[ib + 1], pos[ib + 2]];
        } else if near_b0(pos, va, b0) && slots_match(pos, indices, first as usize, slot) {
            matches += 1;
            if matches > 1 { return false; }
        }
    }
    if count < 2 || !count.is_multiple_of(2) || matches != 1 { return false; }

    let mut slots: Vec<u32> = Vec::new();
    for (slot, &val) in links.iter().enumerate() {
        if val != UNPAIRED { continue; }
        let (va, vb) = (indices[slot], indices[next_slot(slot)]);
        if weld_id(indexed, corner, va, slot) == weld_id(indexed, corner, vb, next_slot(slot)) { continue; }
        if !pt_finite(pos, va) || !pt_finite(pos, vb) { return false; }
        slots.push(slot as u32);
    }
    let Some(partner) = pair_slots_sweep(pos, indices, &slots) else { return false; };
    for (ei, &p) in partner.iter().enumerate() {
        if p >= AMBIGUOUS || partner[p as usize] != ei as u32 { return false; }
    }
    let span_start = closed_tris.len();
    for t in 0..(links.len() / 3) { closed_tris.push(t); }
    let group = &closed_tris[span_start..];
    let vol6 = closed_vol6(group, indices, indexed, corner, vpos);
    closed_spans.push(ClosedSpan::new(span_start, group, flip, vol6));
    true
}

#[cold]
#[inline(never)]
fn first_slot_has_unique_partner(pos: &[f32], indices: &[u32], slots: &[u32]) -> bool {
    if slots.len() < 2 || !slots.len().is_multiple_of(2) { return false; }
    let s0 = slots[0] as usize;
    let ib = indices[next_slot(s0)] as usize * 3;
    let b0 = [pos[ib], pos[ib + 1], pos[ib + 2]];
    let mut matches = 0u32;
    for &sj in &slots[1..] {
        if near_b0(pos, indices[sj as usize], b0) && slots_match(pos, indices, s0, sj as usize) {
            matches += 1;
            if matches > 1 { return false; }
        }
    }
    matches == 1
}

#[inline]
fn near_b0(pos: &[f32], va: u32, b0: [f32; 3]) -> bool {
    let ia = va as usize * 3;
    (pos[ia] - b0[0]).abs() <= MAX_AXIS_DIFF_F32
        && (pos[ia + 1] - b0[1]).abs() <= MAX_AXIS_DIFF_F32
        && (pos[ia + 2] - b0[2]).abs() <= MAX_AXIS_DIFF_F32
}

#[cold]
#[inline(never)]
fn pair_slots_sweep(pos: &[f32], indices: &[u32], slots: &[u32]) -> Option<Vec<u32>> {
    let n = slots.len();
    let mut order: Vec<u64> = Vec::new();
    let mut partner: Vec<u32> = Vec::new();
    for (ei, &s) in slots.iter().enumerate() {
        let k = f32_sort_key(edge_key(pos, indices, s as usize) as f32) as u64;
        order.push((k << 32) | (ei as u64));
        partner.push(UNPAIRED_PARTNER);
    }
    order.sort_unstable();

    let mut work = 0usize;
    for a in 0..n {
        let iu = (order[a] & 0xffff_ffff) as usize;
        let si = slots[iu] as usize;
        let limit = ((f32_sort_key((edge_key(pos, indices, si) + KEY_TOL) as f32) as u64) << 32) | 0xffff_ffff;
        let mut b = a + 1;
        while b < n && order[b] <= limit {
            work += 1;
            if work > PAIR_WORK_BUDGET { return None; }
            let ju = (order[b] & 0xffff_ffff) as usize;
            if slots_match(pos, indices, si, slots[ju] as usize) {
                partner[iu] = if partner[iu] == UNPAIRED_PARTNER { ju as u32 } else { AMBIGUOUS };
                partner[ju] = if partner[ju] == UNPAIRED_PARTNER { iu as u32 } else { AMBIGUOUS };
            }
            b += 1;
        }
    }
    Some(partner)
}

#[cold]
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn walk_comp(
    pos: &[f32], indices: &[u32], indexed: bool, corner: &[u32],
    edge_tris: &EdgeAdjacency, visited: &mut [bool], stack: &mut Vec<usize>,
    seed: usize, mut slots_out: Option<&mut Vec<u32>>, mut tris_out: Option<&mut Vec<usize>>,
) -> bool {
    stack.clear();
    stack.push(seed);
    visited[seed] = true;
    while let Some(t) = stack.pop() {
        if let Some(ref mut out) = tris_out { out.push(t); }
        let base = t * 3;
        if let Some(links) = edge_tris.dense_links() {
            for s in 0..3 {
                let half = base + s;
                let val = links[half];
                if val < NONMANIFOLD {
                    let nb = (val & PAYLOAD_MASK) as usize / 3;
                    if !visited[nb] { visited[nb] = true; stack.push(nb); }
                } else if let Some(ref mut out) = slots_out {
                    if val == NONMANIFOLD { return false; }
                    let (va, vb) = (indices[half], indices[next_slot(half)]);
                    if weld_id(indexed, corner, va, half) != weld_id(indexed, corner, vb, next_slot(half)) {
                        if !pt_finite(pos, va) || !pt_finite(pos, vb) { return false; }
                        out.push(half as u32);
                    }
                }
            }
        } else {
            #[cfg(any(not(target_arch = "wasm32"), test))]
            for s in 0..3 {
                let half = base + s;
                let (va, vb) = (indices[half], indices[next_slot(half)]);
                let (wa, wb) = (weld_id(indexed, corner, va, half), weld_id(indexed, corner, vb, next_slot(half)));
                if wa == wb { continue; }
                let key = if wa < wb { (wa, wb) } else { (wb, wa) };
                if let Some(ref mut out) = slots_out {
                    match edge_tris.wide_edge_count(key) {
                        1 => {
                            if !pt_finite(pos, va) || !pt_finite(pos, vb) { return false; }
                            out.push(half as u32);
                        }
                        2 => {
                            for (nb, _) in edge_tris.neighbors(key, half).1 {
                                if nb != usize::MAX && nb != t && !visited[nb] { visited[nb] = true; stack.push(nb); }
                            }
                        }
                        _ => return false,
                    }
                } else {
                    for (nb, _) in edge_tris.neighbors(key, half).1 {
                        if nb != usize::MAX && nb != t && !visited[nb] { visited[nb] = true; stack.push(nb); }
                    }
                }
            }
        }
    }
    true
}

#[cold]
#[inline(never)]
fn closed_vol6(tris: &[usize], indices: &[u32], indexed: bool, corner: &[u32], vpos: &[[f64; 3]]) -> f64 {
    let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
    for &t in tris {
        let b = t * 3;
        for s in 0..3 {
            let p = vpos[weld_id(indexed, corner, indices[b + s], b + s) as usize];
            for k in 0..3 { lo[k] = lo[k].min(p[k]); hi[k] = hi[k].max(p[k]); }
        }
    }
    let o = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5, (lo[2] + hi[2]) * 0.5];
    let mut sum = 0.0f64;
    for &t in tris {
        let b = t * 3;
        let a = vpos[weld_id(indexed, corner, indices[b], b) as usize];
        let p = vpos[weld_id(indexed, corner, indices[b + 1], b + 1) as usize];
        let c = vpos[weld_id(indexed, corner, indices[b + 2], b + 2) as usize];
        sum += tetra_volume6(&a, &p, &c, &o);
    }
    sum
}

#[inline]
fn next_slot(slot: usize) -> usize { if slot % 3 == 2 { slot - 2 } else { slot + 1 } }

#[inline]
fn weld_id(indexed: bool, corner: &[u32], v: u32, slot: usize) -> u32 {
    if indexed { corner[v as usize] } else { corner[slot] }
}

#[inline]
fn pt_finite(pos: &[f32], vi: u32) -> bool {
    let i = vi as usize * 3;
    pos[i].is_finite() && pos[i + 1].is_finite() && pos[i + 2].is_finite()
}

#[cold]
#[inline(never)]
fn edge_key(pos: &[f32], indices: &[u32], slot: usize) -> f64 {
    let (ia, ib) = (indices[slot] as usize * 3, indices[next_slot(slot)] as usize * 3);
    (pos[ia] as f64 + pos[ib] as f64)
        + (pos[ia + 1] as f64 + pos[ib + 1] as f64) * 0.5
        + (pos[ia + 2] as f64 + pos[ib + 2] as f64) * 0.25
}

#[inline]
fn f32_sort_key(v: f32) -> u32 {
    let b = v.to_bits();
    if b & 0x8000_0000 != 0 { !b } else { b ^ 0x8000_0000 }
}

#[cold]
#[inline(never)]
fn slots_match(pos: &[f32], indices: &[u32], si: usize, sj: usize) -> bool {
    if si / 3 == sj / 3 { return false; }
    let (a0, b0) = (indices[si], indices[next_slot(si)]);
    let (a1, b1) = (indices[sj], indices[next_slot(sj)]);
    close_pts(pos, a0, b1) && close_pts(pos, b0, a1)
}

#[cold]
#[inline(never)]
fn close_pts(pos: &[f32], va: u32, vb: u32) -> bool {
    let (ia, ib) = (va as usize * 3, vb as usize * 3);
    let mut dist_sq = 0.0f64;
    for k in 0..3 {
        let (a, b) = (pos[ia + k], pos[ib + k]);
        let diff = (a as f64 - b as f64).abs();
        if diff > MAX_AXIS_DIFF { return false; }
        let mag = a.abs().max(b.abs()).min(1024.0);
        let ulp = ((f32::from_bits(mag.to_bits() + 1) - mag) as f64).min(MAX_ULP_SLACK);
        let residual = (diff - ulp).max(0.0);
        dist_sq += residual * residual;
    }
    dist_sq <= BASE_TOL_SQ
}

#[cold]
#[inline(never)]
fn uf_find(parent: &mut [u32], mut x: u32) -> u32 {
    while parent[x as usize] != x {
        let p = parent[x as usize];
        parent[x as usize] = parent[p as usize];
        x = p;
    }
    x
}
