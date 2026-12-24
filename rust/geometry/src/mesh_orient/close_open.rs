// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY when Stage 1 left `!verdict.all_closed` under an exact weld (zero
//! Stage-1 hot-loop edits). Single-component open surfaces reject in one
//! zero-allocation triangle-level scan of Stage 1's dense link table; surviving
//! candidates pair opposite boundary edges by endpoint distance (`BASE_TOL` +
//! capped per-axis f32 ULP slack) via a 1D sweep.

use super::adjacency::{NONMANIFOLD, PAYLOAD_MASK, SAME_DIR_BIT, UNPAIRED};
use super::nesting::ClosedSpan;
use super::{OrientScratch, OrientVerdict};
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

#[inline(never)]
pub(super) fn try_repair_open(
    mesh: &Mesh,
    indexed: bool,
    scratch: &mut OrientScratch,
    verdict: &mut OrientVerdict,
) {
    let Some(links) = scratch.edge_tris.dense_links() else { return; };
    if verdict.components == 1
        && !single_dense_may_close(&mesh.positions, &mesh.indices, indexed, &scratch.corner, links)
    {
        return;
    }
    close_open_components(mesh, indexed, scratch, verdict);
}

/// Fast zero-allocation prefilter for a single open component on `Storage::Dense`.
/// Interior triangles (all 3 links `< SAME_DIR_BIT`) skip in one bitwise OR;
/// any non-manifold or opposite-winding interior edge (`SAME_DIR_BIT..=NONMANIFOLD`)
/// rejects immediately; otherwise verifies `slots[0]` has a unique partner.
fn single_dense_may_close(
    pos: &[f32], indices: &[u32], indexed: bool, corner: &[u32], links: &[u32],
) -> bool {
    let (mut first, mut b0, mut count, mut matches) = (usize::MAX, [0.0f32; 3], 0usize, 0u32);
    let mut i = 0;
    while i + 2 < links.len() {
        if (links[i] | links[i + 1] | links[i + 2]) < SAME_DIR_BIT {
            i += 3;
            continue;
        }
        for s in 0..3 {
            let slot = i + s;
            let val = links[slot];
            if val < SAME_DIR_BIT { continue; }
            if val != UNPAIRED { return false; }
            let next = if s == 2 { i } else { slot + 1 };
            let (va, vb) = (indices[slot], indices[next]);
            if weld_id(indexed, corner, va, slot) == weld_id(indexed, corner, vb, next) { continue; }
            count += 1;
            if first == usize::MAX {
                first = slot;
                let ib = vb as usize * 3;
                b0 = [pos[ib], pos[ib + 1], pos[ib + 2]];
            } else {
                let ia = va as usize * 3;
                if (pos[ia] - b0[0]).abs() <= MAX_AXIS_DIFF_F32
                    && (pos[ia + 1] - b0[1]).abs() <= MAX_AXIS_DIFF_F32
                    && (pos[ia + 2] - b0[2]).abs() <= MAX_AXIS_DIFF_F32
                    && slots_match(pos, indices, first, slot)
                {
                    matches += 1;
                    if matches > 1 { return false; }
                }
            }
        }
        i += 3;
    }
    count >= 2 && count.is_multiple_of(2) && matches == 1
}

#[cold]
#[inline(never)]
fn close_open_components(
    mesh: &Mesh,
    indexed: bool,
    scratch: &mut OrientScratch,
    verdict: &mut OrientVerdict,
) {
    let Some(links) = scratch.edge_tris.dense_links() else { return; };
    let (pos, indices) = (&mesh.positions, &mesh.indices);
    let ntri = links.len() / 3;

    scratch.visited.fill(false);
    for &t in &scratch.closed_tris { scratch.visited[t] = true; }

    let mut slots: Vec<u32> = Vec::new();
    let mut edge_comps: Vec<u32> = Vec::new();
    let mut open_tris: Vec<usize> = Vec::new();
    let mut tri_spans: Vec<(usize, usize)> = Vec::new();
    let mut group_ok: Vec<u32> = Vec::new();
    let mut any_still_open = false;

    for seed in 0..ntri {
        if scratch.visited[seed] { continue; }
        let c = tri_spans.len();
        let tri_start = open_tris.len();
        let slot_start = slots.len();
        scratch.stack.clear();
        scratch.stack.push(seed);
        scratch.visited[seed] = true;
        let (mut ok, mut comp_closed) = (true, true);
        while let Some(t) = scratch.stack.pop() {
            open_tris.push(t);
            let base = t * 3;
            for s in 0..3 {
                let half = base + s;
                let val = links[half];
                if val < NONMANIFOLD {
                    if val >= SAME_DIR_BIT { ok = false; }
                    let nb = (val & PAYLOAD_MASK) as usize / 3;
                    if !scratch.visited[nb] {
                        scratch.visited[nb] = true;
                        scratch.stack.push(nb);
                    }
                } else {
                    comp_closed = false;
                    if val == NONMANIFOLD {
                        ok = false;
                    } else if ok {
                        let next = if s == 2 { base } else { half + 1 };
                        let (va, vb) = (indices[half], indices[next]);
                        if weld_id(indexed, &scratch.corner, va, half) != weld_id(indexed, &scratch.corner, vb, next) {
                            if !pt_finite(pos, va) || !pt_finite(pos, vb) { ok = false; }
                            else { slots.push(half as u32); edge_comps.push(c as u32); }
                        }
                    }
                }
            }
        }
        tri_spans.push((tri_start, open_tris.len()));
        if ok && slots.len() > slot_start {
            group_ok.push(1);
        } else {
            slots.truncate(slot_start);
            edge_comps.truncate(slot_start);
            group_ok.push(0);
            if !comp_closed || open_tris.len() - tri_start <= 1 { any_still_open = true; }
        }
    }

    let n = slots.len();
    let n_comps = tri_spans.len();
    if n < 2 { return; }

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
            if work > PAIR_WORK_BUDGET { return; }
            let ju = (order[b] & 0xffff_ffff) as usize;
            if slots_match(pos, indices, si, slots[ju] as usize) {
                partner[iu] = if partner[iu] == UNPAIRED_PARTNER { ju as u32 } else { AMBIGUOUS };
                partner[ju] = if partner[ju] == UNPAIRED_PARTNER { iu as u32 } else { AMBIGUOUS };
            }
            b += 1;
        }
    }

    let mut uf: Vec<u32> = Vec::new();
    for c in 0..n_comps { uf.push(c as u32); }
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
        let span_start = scratch.closed_tris.len();
        let mut members = 0u32;
        for (c, &(ts, te)) in tri_spans.iter().enumerate().skip(r) {
            if uf_find(&mut uf, c as u32) as usize == r {
                scratch.closed_tris.extend_from_slice(&open_tris[ts..te]);
                members += 1;
            }
        }
        let group = &scratch.closed_tris[span_start..];
        if group.len() <= 1 {
            scratch.closed_tris.truncate(span_start);
            any_still_open = true;
            continue;
        }
        let vol6 = closed_vol6(group, indices, indexed, &scratch.corner, &scratch.vpos);
        scratch.closed_spans.push(ClosedSpan::new(span_start, group, &scratch.flip, vol6));
        merged_reduction += members - 1;
    }
    verdict.components -= merged_reduction;
    if !any_still_open { verdict.all_closed = true; }
}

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
