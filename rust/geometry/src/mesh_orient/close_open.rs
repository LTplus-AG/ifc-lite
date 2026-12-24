// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY on the cold path when Stage 1 left at least one orientable,
//! consistently-wound open component under an exact weld. Single-component open
//! surfaces reject in one zero-allocation 4-slot scan of Stage 1's dense links
//! checking only the first boundary edge's x-window; surviving candidates pair
//! opposite boundary edges by endpoint distance (`BASE_TOL` + capped per-axis
//! f32 ULP slack) via a 1D sweep reusing `[u64]::sort_unstable`.

use super::adjacency::{EdgeAdjacency, NONMANIFOLD, PAYLOAD_MASK, UNPAIRED};
use super::nesting::ClosedSpan;
use super::OrientVerdict;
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
pub(super) fn try_repair_open(
    mesh: &Mesh,
    indexed: bool,
    corner: &[u32],
    edge_tris: &EdgeAdjacency,
    visited: &mut [bool],
    stack: &mut Vec<usize>,
    open_seeds: &[u32],
    closed_tris: &mut Vec<usize>,
    closed_spans: &mut Vec<ClosedSpan>,
    verdict: &mut OrientVerdict,
) {
    let Some(links) = edge_tris.dense_links() else { return; };
    let (pos, indices) = (&mesh.positions, &mesh.indices);
    if verdict.components == 1 && !single_dense_may_close(pos, indices, indexed, corner, links) {
        return;
    }

    let n_comps = open_seeds.len();
    let mut any_still_open = (closed_spans.len() + n_comps) != verdict.components as usize
        || closed_spans.iter().any(|s| s.end - s.start <= 1);

    visited.fill(false);
    let (mut slots, mut edge_comps, mut open_tris, mut tri_starts, mut group_ok) =
        (Vec::<u32>::new(), Vec::<u32>::new(), Vec::<u32>::new(), Vec::<u32>::new(), Vec::<u32>::new());
    let mut valid_comps = 0usize;

    for (c, &seed) in open_seeds.iter().enumerate() {
        let tri_start = open_tris.len() as u32;
        let slot_start = slots.len();
        tri_starts.push(tri_start);
        stack.clear();
        stack.push(seed as usize);
        visited[seed as usize] = true;
        let mut ok = true;
        'walk: while let Some(t) = stack.pop() {
            open_tris.push(t as u32);
            let base = t * 3;
            for s in 0..3 {
                let half = base + s;
                let val = links[half];
                if val < NONMANIFOLD {
                    let nb = (val & PAYLOAD_MASK) as usize / 3;
                    if !visited[nb] {
                        visited[nb] = true;
                        stack.push(nb);
                    }
                } else if val == NONMANIFOLD {
                    ok = false;
                    break 'walk;
                } else {
                    let next = if s == 2 { base } else { half + 1 };
                    let (va, vb) = (indices[half], indices[next]);
                    if va != vb && weld_id(indexed, corner, va, half) != weld_id(indexed, corner, vb, next) {
                        slots.push(half as u32);
                        edge_comps.push(c as u32);
                    }
                }
            }
        }
        if ok && slots.len() > slot_start {
            group_ok.push(1);
            valid_comps += 1;
        } else {
            slots.truncate(slot_start);
            edge_comps.truncate(slot_start);
            group_ok.push(0);
            any_still_open = true;
        }
    }
    tri_starts.push(open_tris.len() as u32);

    let n = slots.len();
    if n < 2 || (valid_comps == 1 && n_comps > 1 && !first_has_unique_partner(pos, indices, &slots)) {
        return;
    }

    let mut order: Vec<u64> = Vec::with_capacity(n);
    let mut partner: Vec<u32> = vec![UNPAIRED_PARTNER; n];
    for (ei, &s) in slots.iter().enumerate() {
        let k = f32_sort_key(edge_key(pos, indices, s as usize) as f32) as u64;
        order.push((k << 32) | (ei as u64));
    }
    order.sort_unstable();

    let mut work = 0usize;
    for a in 0..n {
        let iu = (order[a] & 0xffff_ffff) as usize;
        let si = slots[iu] as usize;
        let lim = f32_sort_key((edge_key(pos, indices, si) + KEY_TOL) as f32).saturating_add(2);
        let limit = ((lim as u64) << 32) | 0xffff_ffff;
        let mut b = a + 1;
        while b < n && order[b] <= limit {
            work += 1;
            if work > PAIR_WORK_BUDGET { return; }
            let ju = (order[b] & 0xffff_ffff) as usize;
            if slots_match(pos, indices, si, slots[ju] as usize) {
                partner[iu] = if partner[iu] == UNPAIRED_PARTNER { ju as u32 } else { AMBIGUOUS };
                partner[ju] = if partner[ju] == UNPAIRED_PARTNER { iu as u32 } else { AMBIGUOUS };
            }
            b += 1;
        }
    }

    let mut uf: Vec<u32> = (0..n_comps as u32).collect();
    for (ei, &p) in partner.iter().enumerate() {
        let c = edge_comps[ei];
        if p < AMBIGUOUS && partner[p as usize] == ei as u32 {
            let (ra, rb) = (uf_find(&mut uf, c), uf_find(&mut uf, edge_comps[p as usize]));
            if ra < rb { uf[rb as usize] = ra; } else if rb < ra { uf[ra as usize] = rb; }
        } else {
            group_ok[c as usize] = 0;
        }
    }
    for c in 0..n_comps {
        let r = uf_find(&mut uf, c as u32) as usize;
        if group_ok[c] == 0 { group_ok[r] = 0; }
    }

    let mut merged_reduction = 0u32;
    for r in 0..n_comps {
        if uf_find(&mut uf, r as u32) as usize != r { continue; }
        if group_ok[r] == 0 { any_still_open = true; continue; }
        let span_start = closed_tris.len();
        let mut members = 0u32;
        for c in r..n_comps {
            if uf_find(&mut uf, c as u32) as usize == r {
                let (ts, te) = (tri_starts[c] as usize, tri_starts[c + 1] as usize);
                for &t in &open_tris[ts..te] { closed_tris.push(t as usize); }
                members += 1;
            }
        }
        if closed_tris.len() - span_start <= 1 {
            closed_tris.truncate(span_start);
            any_still_open = true;
            continue;
        }
        closed_spans.push(ClosedSpan { start: span_start, end: closed_tris.len(), vol6: 0.0, authored: 0 });
        merged_reduction += members - 1;
    }
    verdict.components -= merged_reduction;
    if !any_still_open { verdict.all_closed = true; }
}

/// Zero-allocation fast prefilter for a single open component on `Storage::Dense`.
/// Rejects on any `SAME_DIR_BIT..=NONMANIFOLD` edge; after finding the first
/// non-degenerate `UNPAIRED` edge, filters all remaining `UNPAIRED` slots by a
/// single f32 x-check before touching `next_slot`, `weld_id`, or `slots_match`.
fn single_dense_may_close(
    pos: &[f32], indices: &[u32], indexed: bool, corner: &[u32], links: &[u32],
) -> bool {
    let (mut first, mut b0x, mut matches) = (usize::MAX, 0.0f32, 0u32);
    let (chunks, tail) = links.as_chunks::<4>();
    let mut check = |slot: usize, val: u32| -> bool {
        if (val as i32) >= 0 { return true; }
        if val != UNPAIRED { return false; }
        if first == usize::MAX {
            let next = next_slot(slot);
            let (va, vb) = (indices[slot], indices[next]);
            if va != vb && weld_id(indexed, corner, va, slot) != weld_id(indexed, corner, vb, next) {
                first = slot;
                b0x = pos[vb as usize * 3];
            }
        } else if (pos[indices[slot] as usize * 3] - b0x).abs() <= MAX_AXIS_DIFF_F32
            && non_degen_match(pos, indices, indexed, corner, first, slot)
        {
            matches += 1;
            if matches > 1 { return false; }
        }
        true
    };
    for (ci, c) in chunks.iter().enumerate() {
        if ((c[0] | c[1] | c[2] | c[3]) as i32) >= 0 { continue; }
        for (k, &val) in c.iter().enumerate() {
            if !check(ci * 4 + k, val) { return false; }
        }
    }
    for (k, &val) in tail.iter().enumerate() {
        if !check(chunks.len() * 4 + k, val) { return false; }
    }
    matches == 1
}

#[cold]
fn non_degen_match(
    pos: &[f32], indices: &[u32], indexed: bool, corner: &[u32], first: usize, slot: usize,
) -> bool {
    let next = next_slot(slot);
    let (va, vb) = (indices[slot], indices[next]);
    va != vb && weld_id(indexed, corner, va, slot) != weld_id(indexed, corner, vb, next)
        && slots_match(pos, indices, first, slot)
}

fn first_has_unique_partner(pos: &[f32], indices: &[u32], slots: &[u32]) -> bool {
    let first = slots[0] as usize;
    let b0x = pos[indices[next_slot(first)] as usize * 3];
    let mut matches = 0u32;
    for &s in &slots[1..] {
        let slot = s as usize;
        if (pos[indices[slot] as usize * 3] - b0x).abs() <= MAX_AXIS_DIFF_F32
            && slots_match(pos, indices, first, slot)
        {
            matches += 1;
            if matches > 1 { return false; }
        }
    }
    matches == 1
}

#[inline]
fn next_slot(slot: usize) -> usize { if slot % 3 == 2 { slot - 2 } else { slot + 1 } }

#[inline]
fn weld_id(indexed: bool, corner: &[u32], v: u32, slot: usize) -> u32 {
    if indexed { corner[v as usize] } else { corner[slot] }
}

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

fn slots_match(pos: &[f32], indices: &[u32], si: usize, sj: usize) -> bool {
    if si / 3 == sj / 3 { return false; }
    let (a0, b0) = (indices[si], indices[next_slot(si)]);
    let (a1, b1) = (indices[sj], indices[next_slot(sj)]);
    close_pts(pos, a0, b1) && close_pts(pos, b0, a1)
}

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
