// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY on the cold path when Stage 1 left at least one consistently-wound,
//! orientable open component under an exact weld. Consumes the pooled boundary
//! half-edge slots recorded on Stage 1's `!closed_edge` cold branch (zero
//! triangle re-walking for open meshes), rejects single open surfaces in O(k)
//! with zero heap allocations, and otherwise pairs opposite boundary edges by
//! endpoint distance (`BASE_TOL` + capped per-axis f32 ULP slack) via a 1D sweep.

use super::adjacency::{EdgeAdjacency, NONMANIFOLD, PAYLOAD_MASK};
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
    open_seeds: &[u32],
    open_slots: &[u32],
    closed_tris: &mut Vec<usize>,
    closed_spans: &mut Vec<ClosedSpan>,
) -> (u32, bool) {
    let n_comps = open_seeds.len() / 3;
    let (pos, indices) = (&mesh.positions, &mesh.indices);

    // Zero-allocation O(k) fast reject for a single open surface (terrains, sheets):
    // every boundary edge (including `slots[0]`) must have a unique partner.
    if n_comps == 1 {
        let slots = &open_slots[open_seeds[1] as usize..open_seeds[2] as usize];
        if !single_comp_fast_check(pos, indices, slots) {
            return (0, true);
        }
    }

    let mut valid_slots: Vec<u32> = Vec::new();
    let mut edge_comps: Vec<u32> = Vec::new();
    let mut group_ok = vec![true; n_comps];
    let mut valid_comps = 0usize;
    let mut any_still_open = false;

    for c in 0..n_comps {
        let slice = &open_slots[open_seeds[c * 3 + 1] as usize..open_seeds[c * 3 + 2] as usize];
        let ok = !slice.is_empty() && slice.iter().all(|&s| {
            let s = s as usize;
            let (va, vb) = (indices[s], indices[next_slot(s)]);
            slot_is_boundary(edge_tris, indexed, corner, va, vb, s)
                && pt_finite(pos, va)
                && pt_finite(pos, vb)
        });
        if ok {
            valid_slots.extend_from_slice(slice);
            if n_comps > 1 {
                edge_comps.resize(valid_slots.len(), c as u32);
            }
            valid_comps += 1;
        } else {
            group_ok[c] = false;
            any_still_open = true;
        }
    }
    if valid_slots.len() < 2
        || (valid_comps == 1 && n_comps > 1 && !single_comp_fast_check(pos, indices, &valid_slots))
    {
        return (0, true);
    }

    let Some(partner) = pair_slots_sweep(pos, indices, &valid_slots) else {
        return (0, true);
    };

    let mut uf: Vec<u32> = (0..n_comps as u32).collect();
    for (ei, &p) in partner.iter().enumerate() {
        let c = if n_comps == 1 { 0 } else { edge_comps[ei] };
        if p < AMBIGUOUS && partner[p as usize] == ei as u32 {
            if n_comps > 1 {
                let (ra, rb) = (uf_find(&mut uf, c), uf_find(&mut uf, edge_comps[p as usize]));
                if ra < rb { uf[rb as usize] = ra; } else if rb < ra { uf[ra as usize] = rb; }
            }
        } else {
            group_ok[c as usize] = false;
        }
    }
    for c in 0..n_comps {
        let r = uf_find(&mut uf, c as u32) as usize;
        if !group_ok[c] {
            group_ok[r] = false;
        }
    }
    if !(0..n_comps).any(|r| uf_find(&mut uf, r as u32) as usize == r && group_ok[r]) {
        return (0, true);
    }

    emit_closed_groups(
        indices, indexed, corner, vpos, edge_tris, visited, stack, flip,
        open_seeds, &mut uf, &group_ok, any_still_open, closed_tris, closed_spans,
    )
}

fn single_comp_fast_check(pos: &[f32], indices: &[u32], slots: &[u32]) -> bool {
    if slots.len() < 2 || !slots.len().is_multiple_of(2) {
        return false;
    }
    let s0 = slots[0] as usize;
    let b0 = indices[next_slot(s0)] as usize * 3;
    let bx0 = pos[b0];
    let mut matches = 0u32;
    for &sj in &slots[1..] {
        let aj = indices[sj as usize] as usize * 3;
        if (pos[aj] - bx0).abs() <= MAX_AXIS_DIFF_F32 && slots_match(pos, indices, s0, sj as usize) {
            matches += 1;
            if matches > 1 {
                return false;
            }
        }
    }
    matches == 1
}

/// Pair opposite boundary slots via a 1D sweep, reusing `[u64]::sort_unstable`
/// already monomorphized in the crate/wasm bundle.
fn pair_slots_sweep(pos: &[f32], indices: &[u32], slots: &[u32]) -> Option<Vec<u32>> {
    let n = slots.len();
    let mut order: Vec<u64> = (0..n)
        .map(|ei| ((f32_sort_key(edge_key(pos, indices, slots[ei] as usize) as f32) as u64) << 32) | (ei as u64))
        .collect();
    order.sort_unstable();

    let mut partner = vec![UNPAIRED_PARTNER; n];
    let mut work = 0usize;
    for a in 0..n {
        let iu = (order[a] & 0xffff_ffff) as usize;
        let si = slots[iu] as usize;
        let limit = ((f32_sort_key((edge_key(pos, indices, si) + KEY_TOL) as f32) as u64) << 32) | 0xffff_ffff;
        let mut b = a + 1;
        while b < n && order[b] <= limit {
            work += 1;
            if work > PAIR_WORK_BUDGET {
                return None;
            }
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

#[allow(clippy::too_many_arguments)]
fn emit_closed_groups(
    indices: &[u32], indexed: bool, corner: &[u32], vpos: &[[f64; 3]],
    edge_tris: &EdgeAdjacency, visited: &mut [bool], stack: &mut Vec<usize>, flip: &[bool],
    open_seeds: &[u32], uf: &mut [u32], group_ok: &[bool], mut any_still_open: bool,
    closed_tris: &mut Vec<usize>, closed_spans: &mut Vec<ClosedSpan>,
) -> (u32, bool) {
    let n_comps = open_seeds.len() / 3;
    let mut merged_reduction = 0u32;
    visited.fill(false);
    for r in 0..n_comps {
        if uf_find(uf, r as u32) as usize != r {
            continue;
        }
        if !group_ok[r] {
            any_still_open = true;
            continue;
        }
        let span_start = closed_tris.len();
        let mut members = 0u32;
        for c in r..n_comps {
            if uf_find(uf, c as u32) as usize == r {
                collect_comp_tris(indices, indexed, corner, edge_tris, visited, stack, open_seeds[c * 3] as usize, closed_tris);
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

#[allow(clippy::too_many_arguments)]
fn collect_comp_tris(
    indices: &[u32], indexed: bool, corner: &[u32], edge_tris: &EdgeAdjacency,
    visited: &mut [bool], stack: &mut Vec<usize>, seed: usize, out: &mut Vec<usize>,
) {
    #[cfg(all(target_arch = "wasm32", not(test)))]
    let _ = (indices, indexed, corner);
    stack.clear();
    stack.push(seed);
    visited[seed] = true;
    while let Some(t) = stack.pop() {
        out.push(t);
        let base = t * 3;
        if let Some(links) = edge_tris.dense_links() {
            for s in 0..3 {
                let val = links[base + s];
                if val < NONMANIFOLD {
                    let nb = (val & PAYLOAD_MASK) as usize / 3;
                    if !visited[nb] { visited[nb] = true; stack.push(nb); }
                }
            }
        } else {
            #[cfg(any(not(target_arch = "wasm32"), test))]
            for s in 0..3 {
                let half = base + s;
                let (wa, wb) = if indexed {
                    (corner[indices[half] as usize], corner[indices[next_slot(half)] as usize])
                } else {
                    (corner[half], corner[next_slot(half)])
                };
                if wa == wb { continue; }
                let key = if wa < wb { (wa, wb) } else { (wb, wa) };
                for (nb, _) in edge_tris.neighbors(key, half).1 {
                    if nb != usize::MAX && nb != t && !visited[nb] { visited[nb] = true; stack.push(nb); }
                }
            }
        }
    }
}

fn closed_vol6(tris: &[usize], indices: &[u32], indexed: bool, corner: &[u32], vpos: &[[f64; 3]]) -> f64 {
    let tri_pts = |t: usize| -> [[f64; 3]; 3] {
        let b = t * 3;
        let vid = |s: usize| if indexed { corner[indices[b + s] as usize] } else { corner[b + s] } as usize;
        [vpos[vid(0)], vpos[vid(1)], vpos[vid(2)]]
    };
    let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
    for &t in tris {
        for p in tri_pts(t) {
            for k in 0..3 { lo[k] = lo[k].min(p[k]); hi[k] = hi[k].max(p[k]); }
        }
    }
    let o = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5, (lo[2] + hi[2]) * 0.5];
    tris.iter().map(|&t| { let [a, b, c] = tri_pts(t); tetra_volume6(&a, &b, &c, &o) }).sum()
}

#[inline]
fn next_slot(slot: usize) -> usize {
    if slot % 3 == 2 { slot - 2 } else { slot + 1 }
}

#[inline]
fn slot_is_boundary(
    edge_tris: &EdgeAdjacency, indexed: bool, corner: &[u32], va: u32, vb: u32, slot: usize,
) -> bool {
    let key = {
        #[cfg(any(not(target_arch = "wasm32"), test))]
        {
            let (wa, wb) = if indexed {
                (corner[va as usize], corner[vb as usize])
            } else {
                (corner[slot], corner[next_slot(slot)])
            };
            if wa < wb { (wa, wb) } else { (wb, wa) }
        }
        #[cfg(all(target_arch = "wasm32", not(test)))]
        {
            let _ = (indexed, corner, va, vb);
            (0, 0)
        }
    };
    edge_tris.is_boundary_slot(key, slot)
}

#[inline]
fn pt_finite(pos: &[f32], vi: u32) -> bool {
    let i = vi as usize * 3;
    pos[i].is_finite() && pos[i + 1].is_finite() && pos[i + 2].is_finite()
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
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

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn slots_match(pos: &[f32], indices: &[u32], si: usize, sj: usize) -> bool {
    if si / 3 == sj / 3 { return false; }
    let (a0, b0) = (indices[si], indices[next_slot(si)]);
    let (a1, b1) = (indices[sj], indices[next_slot(sj)]);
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
