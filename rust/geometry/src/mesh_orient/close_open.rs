// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY on the cold path when Stage 1 left at least one consistently-wound,
//! orientable open component under an exact weld. Pairs open boundary EDGES by
//! opposite endpoint distance (`a0 ~ b1 && b0 ~ a1`) using unrounded `f32`
//! coordinates via a widest-axis 1D sweep. Every open edge of a merged group
//! must find a unique opposite partner within `BASE_TOL` plus capped per-axis
//! f32 ULP slack; otherwise the group stays open and untouched as on Stage 1.

use super::adjacency::EdgeAdjacency;
use crate::Mesh;

const BASE_TOL: f64 = 2.0e-5;
const BASE_TOL_SQ: f64 = BASE_TOL * BASE_TOL;
const MAX_ULP_SLACK: f64 = 6.2e-5;
const MAX_AXIS_DIFF: f64 = BASE_TOL + MAX_ULP_SLACK;

const UNPAIRED: u32 = u32::MAX;
const AMBIGUOUS: u32 = u32::MAX - 1;
const PAIR_WORK_BUDGET: usize = 16_384;

/// Cold Stage-2 pass invoked only when Stage 1 left an eligible open component.
/// Appends any newly closed groups to `closed_tris` and records `(start, end)`
/// in `newly_closed`. Returns `(merged_component_reduction, any_still_open)`.
#[cold]
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(super) fn try_close_open(
    mesh: &Mesh,
    tv: &dyn Fn(usize) -> [u32; 3],
    edge_tris: &EdgeAdjacency,
    open_tris: &[usize],
    open_spans: &[(usize, usize)],
    closed_tris: &mut Vec<usize>,
    newly_closed: &mut Vec<(usize, usize)>,
) -> (u32, bool) {
    let n_comps = open_spans.len();
    let pos = &mesh.positions;
    // Flat 4-u32 records `[comp, tri, va, vb]` in a `Vec<u32>` (zero new RawVec).
    let mut edges: Vec<u32> = Vec::new();
    let mut group_ok = vec![true; n_comps];
    let mut any_still_open = false;

    for (comp_id, &(s, e)) in open_spans.iter().enumerate() {
        let edge_start = edges.len();
        let mut eligible = true;
        for &t in &open_tris[s..e] {
            let v = tv(t);
            let dirs = [(v[0], v[1]), (v[1], v[2]), (v[2], v[0])];
            for (slot, &(a, b)) in dirs.iter().enumerate() {
                if a == b {
                    continue;
                }
                let key = if a < b { (a, b) } else { (b, a) };
                match edge_tris.edge_is_boundary(key, t * 3 + slot) {
                    Some(true) if eligible => {
                        let va = mesh.indices[3 * t + slot];
                        let vb = mesh.indices[3 * t + (slot + 1) % 3];
                        if pt_finite(pos, va) && pt_finite(pos, vb) {
                            edges.extend_from_slice(&[comp_id as u32, t as u32, va, vb]);
                        } else {
                            eligible = false;
                        }
                    }
                    Some(true) | Some(false) => {}
                    None => eligible = false,
                }
            }
        }
        if !eligible || edges.len() == edge_start {
            edges.truncate(edge_start);
            group_ok[comp_id] = false;
            any_still_open = true;
        }
    }

    let n_edges = edges.len() / 4;
    if n_edges < 2 {
        return (0, true);
    }

    let Some(partner) = pair_edges_sweep(pos, &edges, n_edges, n_comps) else {
        return (0, true);
    };

    let mut uf_parent: Vec<u32> = (0..n_comps as u32).collect();
    for ei in 0..n_edges {
        let p = partner[ei];
        let c = edges[ei * 4];
        if p < AMBIGUOUS && partner[p as usize] == ei as u32 {
            uf_union(&mut uf_parent, c, edges[p as usize * 4]);
        } else {
            group_ok[c as usize] = false;
        }
    }

    let mut root_head = vec![UNPAIRED; n_comps];
    let mut comp_next = vec![UNPAIRED; n_comps];
    for c in (0..n_comps).rev() {
        let r = uf_find(&mut uf_parent, c as u32) as usize;
        if !group_ok[c] {
            group_ok[r] = false;
        }
        comp_next[c] = root_head[r];
        root_head[r] = c as u32;
    }

    let mut merged_reduction = 0u32;
    for r in 0..n_comps {
        let head = root_head[r];
        if head == UNPAIRED {
            continue;
        }
        if !group_ok[r] {
            any_still_open = true;
            continue;
        }
        let span_start = closed_tris.len();
        let mut members = 0u32;
        let mut cur = head;
        while cur != UNPAIRED {
            let (s, e) = open_spans[cur as usize];
            closed_tris.extend_from_slice(&open_tris[s..e]);
            members += 1;
            cur = comp_next[cur as usize];
        }
        if closed_tris.len() - span_start <= 1 {
            closed_tris.truncate(span_start);
            any_still_open = true;
            continue;
        }
        newly_closed.push((span_start, closed_tris.len()));
        merged_reduction += members - 1;
    }
    (merged_reduction, any_still_open)
}

fn pair_edges_sweep(pos: &[f32], edges: &[u32], n_edges: usize, n_comps: usize) -> Option<Vec<u32>> {
    let mut min_m = [f64::INFINITY; 3];
    let mut max_m = [f64::NEG_INFINITY; 3];
    let mut min_idx = [0usize; 3];
    for ei in 0..n_edges {
        let (ia, ib) = (edges[ei * 4 + 2] as usize * 3, edges[ei * 4 + 3] as usize * 3);
        for k in 0..3 {
            let m = 0.5 * (pos[ia + k] as f64 + pos[ib + k] as f64);
            if m < min_m[k] {
                min_m[k] = m;
                min_idx[k] = ei;
            }
            if m > max_m[k] {
                max_m[k] = m;
            }
        }
    }
    let span = [max_m[0] - min_m[0], max_m[1] - min_m[1], max_m[2] - min_m[2]];
    let axis = if span[1] > span[0] && span[1] >= span[2] {
        1
    } else if span[2] > span[0] {
        2
    } else {
        0
    };
    let mid = |ei: usize| -> f64 {
        let (ia, ib) = (edges[ei * 4 + 2] as usize * 3, edges[ei * 4 + 3] as usize * 3);
        0.5 * (pos[ia + axis] as f64 + pos[ib + axis] as f64)
    };

    // O(k) zero-sort fast reject for a single open surface (terrains, sheets).
    if n_comps == 1 {
        let probe = min_idx[axis];
        let limit = mid(probe) + MAX_AXIS_DIFF;
        let mut matches = 0u32;
        for ej in 0..n_edges {
            if ej != probe && mid(ej) <= limit && edges_match(pos, edges, probe, ej) {
                matches += 1;
                if matches > 1 {
                    return None;
                }
            }
        }
        if matches != 1 {
            return None;
        }
    }

    // Reuse `Vec<(usize, usize)>::sort_unstable()` already monomorphized in the crate.
    let mut order: Vec<(usize, usize)> = (0..n_edges)
        .map(|ei| (f32_sort_key(mid(ei) as f32), ei))
        .collect();
    order.sort_unstable();

    let mut partner = vec![UNPAIRED; n_edges];
    let mut work = 0usize;
    for a in 0..n_edges {
        let iu = order[a].1;
        let limit_key = f32_sort_key((mid(iu) + MAX_AXIS_DIFF) as f32);
        let mut b = a + 1;
        while b < n_edges && order[b].0 <= limit_key {
            work += 1;
            if work > PAIR_WORK_BUDGET {
                return None;
            }
            let ju = order[b].1;
            if edges_match(pos, edges, iu, ju) {
                partner[iu] = if partner[iu] == UNPAIRED { ju as u32 } else { AMBIGUOUS };
                partner[ju] = if partner[ju] == UNPAIRED { iu as u32 } else { AMBIGUOUS };
            }
            b += 1;
        }
    }
    Some(partner)
}

#[inline]
fn pt_finite(pos: &[f32], vi: u32) -> bool {
    let i = vi as usize * 3;
    pos[i].is_finite() && pos[i + 1].is_finite() && pos[i + 2].is_finite()
}

#[inline]
fn f32_sort_key(v: f32) -> usize {
    let b = v.to_bits();
    (if b & 0x8000_0000 != 0 { !b } else { b ^ 0x8000_0000 }) as usize
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn edges_match(pos: &[f32], edges: &[u32], i: usize, j: usize) -> bool {
    let (bi, bj) = (i * 4, j * 4);
    edges[bi + 1] != edges[bj + 1]
        && close_pts(pos, edges[bi + 2], edges[bj + 3])
        && close_pts(pos, edges[bi + 3], edges[bj + 2])
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn close_pts(pos: &[f32], va: u32, vb: u32) -> bool {
    let (ia, ib) = (va as usize * 3, vb as usize * 3);
    let mut dist_sq = 0.0f64;
    for k in 0..3 {
        let (a, b) = (pos[ia + k], pos[ib + k]);
        let diff = (a as f64 - b as f64).abs();
        if diff > MAX_AXIS_DIFF {
            return false;
        }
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

fn uf_union(parent: &mut [u32], a: u32, b: u32) {
    let ra = uf_find(parent, a);
    let rb = uf_find(parent, b);
    if ra < rb {
        parent[rb as usize] = ra;
    } else if rb < ra {
        parent[ra as usize] = rb;
    }
}
