// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY on the cold path when Stage 1 left at least one consistently-wound,
//! orientable open component under an exact weld. Consumes the non-closed
//! half-edge slots recorded during Stage 1 directly (zero re-scan of interior
//! triangles), pairs opposite boundary edges by endpoint distance (`BASE_TOL`
//! plus capped per-axis f32 ULP slack) via a 3D diagonal-projection 1D sweep,
//! and closes a merged component group only when every open edge finds a unique
//! opposite partner.

use super::adjacency::EdgeAdjacency;
use crate::Mesh;

const BASE_TOL: f64 = 2.0e-5;
const BASE_TOL_SQ: f64 = BASE_TOL * BASE_TOL;
const MAX_ULP_SLACK: f64 = 6.2e-5;
const MAX_AXIS_DIFF: f64 = BASE_TOL + MAX_ULP_SLACK;
/// Diagonal weights sum to 2.0, so any opposite-edge pair within `MAX_AXIS_DIFF`
/// per axis has projected keys within `2.0 * MAX_AXIS_DIFF` (+ rounding margin).
const KEY_TOL: f64 = 2.001 * MAX_AXIS_DIFF;

const UNPAIRED: u32 = u32::MAX;
const AMBIGUOUS: u32 = u32::MAX - 1;
const PAIR_WORK_BUDGET: usize = 16_384;

/// Cold Stage-2 pass invoked only when Stage 1 left eligible open component(s).
/// `open_spans` stores 4 `usize`s per component: `[tri_start, tri_end, slot_start, slot_end]`.
/// Appends newly closed triangles to `closed_tris` and `[start, end]` pairs to `newly_closed`.
#[cold]
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(super) fn try_close_open(
    mesh: &Mesh,
    indexed: bool,
    corner: &[u32],
    edge_tris: &EdgeAdjacency,
    open_tris: &[usize],
    open_slots: &[u32],
    open_spans: &[usize],
    closed_tris: &mut Vec<usize>,
    newly_closed: &mut Vec<usize>,
) -> (u32, bool) {
    let n_comps = open_spans.len() / 4;
    let (pos, indices) = (&mesh.positions, &mesh.indices);

    // Zero-allocation O(k) fast reject for a single open surface (terrains, sheets).
    if n_comps == 1 && !single_comp_may_close(pos, indices, indexed, corner, edge_tris, &open_slots[open_spans[2]..open_spans[3]]) {
        return (0, true);
    }

    let mut group_ok = vec![true; n_comps];
    let mut any_still_open = false;
    let mut edge_slots: Vec<u32> = Vec::with_capacity(open_slots.len());
    let mut edge_comps: Vec<u32> = Vec::with_capacity(open_slots.len());

    for (c, span) in open_spans.chunks_exact(4).enumerate() {
        let slots = &open_slots[span[2]..span[3]];
        if !slots.is_empty() && slots.iter().all(|&s| slot_valid(pos, indices, indexed, corner, edge_tris, s as usize)) {
            edge_slots.extend_from_slice(slots);
            edge_comps.resize(edge_slots.len(), c as u32);
        } else {
            group_ok[c] = false;
            any_still_open = true;
        }
    }

    let Some(partner) = pair_slots_sweep(pos, indices, &edge_slots) else {
        return (0, true);
    };

    let mut uf: Vec<u32> = (0..n_comps as u32).collect();
    for ei in 0..edge_slots.len() {
        let p = partner[ei];
        let c = edge_comps[ei];
        if p < AMBIGUOUS && partner[p as usize] == ei as u32 {
            let (ra, rb) = (uf_find(&mut uf, c), uf_find(&mut uf, edge_comps[p as usize]));
            if ra < rb { uf[rb as usize] = ra; } else if rb < ra { uf[ra as usize] = rb; }
        } else {
            group_ok[c as usize] = false;
        }
    }

    let mut by_root: Vec<(usize, usize)> = (0..n_comps)
        .map(|c| {
            let r = uf_find(&mut uf, c as u32) as usize;
            if !group_ok[c] { group_ok[r] = false; }
            (r, c)
        })
        .collect();
    by_root.sort_unstable();

    let mut merged_reduction = 0u32;
    let mut i = 0;
    while i < n_comps {
        let r = by_root[i].0;
        let mut j = i + 1;
        while j < n_comps && by_root[j].0 == r { j += 1; }
        if !group_ok[r] {
            any_still_open = true;
        } else {
            let span_start = closed_tris.len();
            for &(_, c) in &by_root[i..j] {
                closed_tris.extend_from_slice(&open_tris[open_spans[c * 4]..open_spans[c * 4 + 1]]);
            }
            if closed_tris.len() - span_start <= 1 {
                closed_tris.truncate(span_start);
                any_still_open = true;
            } else {
                newly_closed.extend_from_slice(&[span_start, closed_tris.len()]);
                merged_reduction += (j - i - 1) as u32;
            }
        }
        i = j;
    }
    (merged_reduction, any_still_open)
}

fn single_comp_may_close(
    pos: &[f32], indices: &[u32], indexed: bool, corner: &[u32], edge_tris: &EdgeAdjacency, slots: &[u32],
) -> bool {
    if slots.len() < 2 || !slots.len().is_multiple_of(2) {
        return false;
    }
    let (mut min_key, mut probe) = (f64::INFINITY, 0usize);
    for (i, &s) in slots.iter().enumerate() {
        let slot = s as usize;
        if !slot_valid(pos, indices, indexed, corner, edge_tris, slot) {
            return false;
        }
        let k = edge_key(pos, indices, slot);
        if k < min_key { min_key = k; probe = i; }
    }
    let limit = min_key + KEY_TOL;
    let probe_slot = slots[probe] as usize;
    let mut matches = 0u32;
    for (j, &s) in slots.iter().enumerate() {
        if j != probe && edge_key(pos, indices, s as usize) <= limit && slots_match(pos, indices, probe_slot, s as usize) {
            matches += 1;
            if matches > 1 { return false; }
        }
    }
    matches == 1
}

fn pair_slots_sweep(pos: &[f32], indices: &[u32], edge_slots: &[u32]) -> Option<Vec<u32>> {
    let n = edge_slots.len();
    if n < 2 {
        return None;
    }
    let mut order: Vec<(usize, usize)> = (0..n)
        .map(|ei| (f32_sort_key(edge_key(pos, indices, edge_slots[ei] as usize) as f32), ei))
        .collect();
    order.sort_unstable();

    let mut partner = vec![UNPAIRED; n];
    let mut work = 0usize;
    for a in 0..n {
        let iu = order[a].1;
        let si = edge_slots[iu] as usize;
        let limit_key = f32_sort_key((edge_key(pos, indices, si) + KEY_TOL) as f32);
        let mut b = a + 1;
        while b < n && order[b].0 <= limit_key {
            work += 1;
            if work > PAIR_WORK_BUDGET { return None; }
            let ju = order[b].1;
            if slots_match(pos, indices, si, edge_slots[ju] as usize) {
                partner[iu] = if partner[iu] == UNPAIRED { ju as u32 } else { AMBIGUOUS };
                partner[ju] = if partner[ju] == UNPAIRED { iu as u32 } else { AMBIGUOUS };
            }
            b += 1;
        }
    }
    Some(partner)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn slot_valid(pos: &[f32], indices: &[u32], indexed: bool, corner: &[u32], edge_tris: &EdgeAdjacency, slot: usize) -> bool {
    if !edge_tris.is_boundary_slot(indices, corner, indexed, slot) {
        return false;
    }
    let (va, vb) = edge_verts(indices, slot);
    let (ia, ib) = (va as usize * 3, vb as usize * 3);
    pos[ia].is_finite() && pos[ia + 1].is_finite() && pos[ia + 2].is_finite()
        && pos[ib].is_finite() && pos[ib + 1].is_finite() && pos[ib + 2].is_finite()
}

#[inline]
fn edge_verts(indices: &[u32], slot: usize) -> (u32, u32) {
    (indices[slot], indices[if slot % 3 == 2 { slot - 2 } else { slot + 1 }])
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn edge_key(pos: &[f32], indices: &[u32], slot: usize) -> f64 {
    let (va, vb) = edge_verts(indices, slot);
    let (ia, ib) = (va as usize * 3, vb as usize * 3);
    0.5 * ((pos[ia] as f64 + pos[ib] as f64)
        + (pos[ia + 1] as f64 + pos[ib + 1] as f64) * 0.618_033_988_75
        + (pos[ia + 2] as f64 + pos[ib + 2] as f64) * 0.381_966_011_25)
}

#[inline]
fn f32_sort_key(v: f32) -> usize {
    let b = v.to_bits();
    (if b & 0x8000_0000 != 0 { !b } else { b ^ 0x8000_0000 }) as usize
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn slots_match(pos: &[f32], indices: &[u32], si: usize, sj: usize) -> bool {
    if si / 3 == sj / 3 { return false; }
    let (a0, b0) = edge_verts(indices, si);
    let (a1, b1) = edge_verts(indices, sj);
    close_pts(pos, a0, b1) && close_pts(pos, b0, a1)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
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

fn uf_find(parent: &mut [u32], mut x: u32) -> u32 {
    while parent[x as usize] != x {
        let p = parent[x as usize];
        parent[x as usize] = parent[p as usize];
        x = p;
    }
    x
}
