// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY on the cold path when Stage 1 left at least one orientable,
//! consistently-wound open component under an exact weld. Single-component open
//! surfaces reject in one zero-allocation triangle scan checking the first
//! boundary edge's 3-axis window; multi-component walks break immediately on
//! non-manifold edges; surviving candidates pair opposite boundary edges by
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
    let (mut slots, mut edge_comps, mut group_ok) = (Vec::<u32>::new(), Vec::<u32>::new(), Vec::<u32>::new());

    for (c, &seed) in open_seeds.iter().enumerate() {
        let slot_start = slots.len();
        stack.clear();
        stack.push(seed as usize);
        visited[seed as usize] = true;
        let mut ok = true;
        'walk: while let Some(t) = stack.pop() {
            let base = t * 3;
            for s in 0..3 {
                let half = base + s;
                let val = links[half];
                if val < NONMANIFOLD {
                    let nb = (val & PAYLOAD_MASK) as usize / 3;
                    if !visited[nb] { visited[nb] = true; stack.push(nb); }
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
        } else {
            slots.truncate(slot_start);
            edge_comps.truncate(slot_start);
            group_ok.push(0);
            any_still_open = true;
        }
    }

    let n = slots.len();
    if n < 2 { return; }

    let (mut keys, mut order, mut partner) = (Vec::<u32>::new(), Vec::<u32>::new(), Vec::<u32>::new());
    for (ei, &s) in slots.iter().enumerate() {
        keys.push(f32_sort_key(edge_key(pts, indices, s as usize) as f32));
        order.push(ei as u32);
        partner.push(UNPAIRED_PARTNER);
    }
    sort_by_key(&mut order, &keys);

    let mut work = 0usize;
    for a in 0..n {
        let iu = order[a] as usize;
        let si = slots[iu] as usize;
        let limit = f32_sort_key((edge_key(pts, indices, si) + KEY_TOL) as f32).saturating_add(2);
        let mut b = a + 1;
        while b < n && keys[order[b] as usize] <= limit {
            work += 1;
            if work > PAIR_WORK_BUDGET { return; }
            let ju = order[b] as usize;
            if slots_match(pts, indices, si, slots[ju] as usize) {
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
    let mut any_closed = false;
    for r in 0..n_comps {
        let root = uf_find(&mut uf, r as u32) as usize;
        if group_ok[r] == 0 { group_ok[root] = 0; }
    }
    for r in 0..n_comps {
        if uf_find(&mut uf, r as u32) as usize == r && group_ok[r] != 0 { any_closed = true; }
    }
    if !any_closed { return; }

    visited.fill(false);
    let mut merged_reduction = 0u32;
    for r in 0..n_comps {
        if uf_find(&mut uf, r as u32) as usize != r { continue; }
        if group_ok[r] == 0 { any_still_open = true; continue; }
        let span_start = closed_tris.len();
        let mut members = 0u32;
        for c in r..n_comps {
            if uf_find(&mut uf, c as u32) as usize != r { continue; }
            stack.clear();
            let seed = open_seeds[c] as usize;
            stack.push(seed);
            visited[seed] = true;
            while let Some(t) = stack.pop() {
                closed_tris.push(t);
                for s in 0..3 {
                    let val = links[t * 3 + s];
                    if val < NONMANIFOLD {
                        let nb = (val & PAYLOAD_MASK) as usize / 3;
                        if !visited[nb] { visited[nb] = true; stack.push(nb); }
                    }
                }
            }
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

/// Zero-allocation prefilter for a single open component on `Storage::Dense`.
fn single_dense_may_close(
    pts: &[[f32; 3]], indices: &[u32], indexed: bool, corner: &[u32], links: &[u32],
) -> bool {
    let (mut first, mut b0, mut matches) = (usize::MAX, [0.0f32; 3], 0u32);
    for (ti, tri) in links.as_chunks::<3>().0.iter().enumerate() {
        if ((tri[0] | tri[1] | tri[2]) as i32) >= 0 { continue; }
        let tbase = ti * 3;
        for (s, &val) in tri.iter().enumerate() {
            if (val as i32) >= 0 { continue; }
            if val != UNPAIRED { return false; }
            let slot = tbase + s;
            if first == usize::MAX {
                let next = if s == 2 { tbase } else { slot + 1 };
                let (va, vb) = (indices[slot], indices[next]);
                if va != vb && weld_id(indexed, corner, va, slot) != weld_id(indexed, corner, vb, next) {
                    first = slot;
                    b0 = pts[vb as usize];
                }
            } else {
                let pa = pts[indices[slot] as usize];
                if (pa[0] - b0[0]).abs() <= MAX_AXIS_DIFF_F32
                    && (pa[1] - b0[1]).abs() <= MAX_AXIS_DIFF_F32
                    && (pa[2] - b0[2]).abs() <= MAX_AXIS_DIFF_F32
                {
                    let next = if s == 2 { tbase } else { slot + 1 };
                    let (va, vb) = (indices[slot], indices[next]);
                    if va != vb && weld_id(indexed, corner, va, slot) != weld_id(indexed, corner, vb, next)
                        && slots_match(pts, indices, first, slot)
                    {
                        matches += 1;
                        if matches > 1 { return false; }
                    }
                }
            }
        }
    }
    matches == 1
}

fn sort_by_key(order: &mut [u32], keys: &[u32]) {
    let (mut start, mut end) = (order.len() / 2, order.len());
    while end > 1 {
        if start > 0 { start -= 1; } else { end -= 1; order.swap(end, 0); }
        let mut root = start;
        while root * 2 + 1 < end {
            let mut c = root * 2 + 1;
            if c + 1 < end && keys[order[c] as usize] < keys[order[c + 1] as usize] { c += 1; }
            if keys[order[root] as usize] < keys[order[c] as usize] {
                order.swap(root, c);
                root = c;
            } else {
                break;
            }
        }
    }
}

fn closed_vol6(tris: &[usize], indices: &[u32], indexed: bool, corner: &[u32], vpos: &[[f64; 3]]) -> f64 {
    let (mut lo, mut hi) = ([f64::MAX; 3], [f64::MIN; 3]);
    for &t in tris {
        for s in 0..3 {
            let p = vpos[weld_id(indexed, corner, indices[t * 3 + s], t * 3 + s) as usize];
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

fn edge_key(pts: &[[f32; 3]], indices: &[u32], slot: usize) -> f64 {
    let (a, b) = (pts[indices[slot] as usize], pts[indices[next_slot(slot)] as usize]);
    (a[0] as f64 + b[0] as f64) + (a[1] as f64 + b[1] as f64) * 0.5 + (a[2] as f64 + b[2] as f64) * 0.25
}

#[inline]
fn f32_sort_key(v: f32) -> u32 {
    let b = v.to_bits();
    if b & 0x8000_0000 != 0 { !b } else { b ^ 0x8000_0000 }
}

fn slots_match(pts: &[[f32; 3]], indices: &[u32], si: usize, sj: usize) -> bool {
    if si / 3 == sj / 3 { return false; }
    let (a0, b0) = (indices[si], indices[next_slot(si)]);
    let (a1, b1) = (indices[sj], indices[next_slot(sj)]);
    close_pts(pts[a0 as usize], pts[b1 as usize]) && close_pts(pts[b0 as usize], pts[a1 as usize])
}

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

fn uf_find(parent: &mut [u32], mut x: u32) -> u32 {
    while parent[x as usize] != x {
        let p = parent[x as usize];
        parent[x as usize] = parent[p as usize];
        x = p;
    }
    x
}
