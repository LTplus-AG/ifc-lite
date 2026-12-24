// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Runs ONLY on the cold path when Stage 1 left at least one orientable open
//! component under an exact weld. Pairs open boundary EDGES directly by
//! opposite endpoint distance (`a0 ~ b1 && b0 ~ a1`) using unrounded `f32`
//! coordinates, via a widest-axis 1D sweep (zero `FxHashMap`, zero Stage-1
//! overhead). Every open edge of a merged group must find a unique opposite
//! partner within `BASE_TOL` plus capped per-axis f32 ULP slack; otherwise the
//! group stays open and untouched, exactly as on Stage 1.

use super::adjacency::EdgeAdjacency;
use super::nesting::ClosedSpan;
use crate::kernel::signed_volume::signed_volume6_of;
use crate::Mesh;

/// Base endpoint tolerance (20 µm): strictly above Stage 1's 10 µm grid cell
/// diagonal (`sqrt(3) * 10 µm ≈ 17.32 µm`), well below 0.1 mm folded sheets.
const BASE_TOL: f64 = 2.0e-5;
const BASE_TOL_SQ: f64 = BASE_TOL * BASE_TOL;

/// Cap on per-axis f32 ULP slack (62 µm, covering `|coord| < 1024 m`).
/// Combined max per-axis difference is 82 µm < 0.1 mm.
const MAX_ULP_SLACK: f64 = 6.2e-5;
const MAX_AXIS_DIFF: f64 = BASE_TOL + MAX_ULP_SLACK;

const UNPAIRED: u32 = u32::MAX;
const AMBIGUOUS: u32 = u32::MAX - 1;
const PAIR_WORK_BUDGET: usize = 1 << 20;

#[derive(Clone, Copy)]
struct OpenEdge {
    comp: u32,
    tri: u32,
    a: [f32; 3],
    b: [f32; 3],
    key: f64,
}

/// Cold Stage-2 pass invoked only when Stage 1 left an orientable open
/// component. Returns `(merged_component_reduction, any_still_open)`.
#[cold]
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(super) fn try_close_open(
    mesh: &Mesh,
    ntri: usize,
    tv: &dyn Fn(usize) -> [u32; 3],
    edge_tris: &EdgeAdjacency,
    visited: &mut [bool],
    flip: &[bool],
    comp: &mut Vec<usize>,
    stack: &mut Vec<usize>,
    closed_tris: &mut Vec<usize>,
    closed_spans: &mut Vec<ClosedSpan>,
    corners: &dyn Fn(usize, bool) -> [[f64; 3]; 3],
) -> (u32, bool) {
    let mut open_tris: Vec<usize> = Vec::new();
    let mut open_spans: Vec<(usize, usize)> = Vec::new();
    let mut open_edges: Vec<OpenEdge> = Vec::new();
    let mut any_still_open = collect_open_edges(
        mesh, ntri, tv, edge_tris, visited, comp, stack, closed_tris,
        &mut open_tris, &mut open_spans, &mut open_edges,
    );
    if open_edges.len() < 2 {
        return (0, any_still_open || !open_spans.is_empty());
    }

    let Some(partner) = pair_edges_1d_sweep(&mut open_edges, open_spans.len()) else {
        return (0, true);
    };

    let n_comps = open_spans.len();
    let mut uf_parent: Vec<u32> = (0..n_comps as u32).collect();
    let mut group_ok = vec![true; n_comps];
    for (ei, edge) in open_edges.iter().enumerate() {
        let p = partner[ei];
        if p < AMBIGUOUS && partner[p as usize] == ei as u32 {
            uf_union(&mut uf_parent, edge.comp, open_edges[p as usize].comp);
        } else {
            group_ok[edge.comp as usize] = false;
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
        let group_tris = &closed_tris[span_start..];
        if group_tris.len() <= 1 {
            closed_tris.truncate(span_start);
            any_still_open = true;
            continue;
        }
        let vol6 = signed_volume6_of(group_tris.iter().map(|&t| corners(t, false)));
        closed_spans.push(ClosedSpan::new(span_start, group_tris, flip, vol6));
        merged_reduction += members - 1;
    }
    (merged_reduction, any_still_open)
}

#[allow(clippy::too_many_arguments)]
fn collect_open_edges(
    mesh: &Mesh,
    ntri: usize,
    tv: &dyn Fn(usize) -> [u32; 3],
    edge_tris: &EdgeAdjacency,
    visited: &mut [bool],
    comp: &mut Vec<usize>,
    stack: &mut Vec<usize>,
    closed_tris: &[usize],
    open_tris: &mut Vec<usize>,
    open_spans: &mut Vec<(usize, usize)>,
    open_edges: &mut Vec<OpenEdge>,
) -> bool {
    visited.fill(false);
    for &t in closed_tris {
        visited[t] = true;
    }
    let pos = |vi: u32| -> [f32; 3] {
        let i = vi as usize * 3;
        [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]
    };
    let mut any_still_open = false;

    for seed in 0..ntri {
        if visited[seed] {
            continue;
        }
        comp.clear();
        stack.clear();
        stack.push(seed);
        visited[seed] = true;
        let comp_id = open_spans.len() as u32;
        let edge_start = open_edges.len();
        let mut closed = true;
        let mut eligible = true;

        while let Some(t) = stack.pop() {
            comp.push(t);
            let v = tv(t);
            let dirs = [(v[0], v[1]), (v[1], v[2]), (v[2], v[0])];
            for (slot, &(a, b)) in dirs.iter().enumerate() {
                if a == b {
                    continue;
                }
                let key = if a < b { (a, b) } else { (b, a) };
                let half_slot = t * 3 + slot;
                match edge_tris.edge_is_boundary(key, half_slot) {
                    Some(true) => {
                        closed = false;
                        if eligible {
                            let pa = pos(mesh.indices[3 * t + slot]);
                            let pb = pos(mesh.indices[3 * t + (slot + 1) % 3]);
                            if pa.iter().chain(&pb).all(|c| c.is_finite()) {
                                open_edges.push(OpenEdge { comp: comp_id, tri: t as u32, a: pa, b: pb, key: 0.0 });
                            } else {
                                eligible = false;
                            }
                        }
                    }
                    None => {
                        closed = false;
                        eligible = false;
                    }
                    Some(false) => {
                        for (nb, same_dir) in edge_tris.neighbors(key, half_slot).1 {
                            if nb == usize::MAX || nb == t {
                                continue;
                            }
                            let need_flip = same_dir.unwrap_or_else(|| {
                                let nv = tv(nb);
                                [(nv[0], nv[1]), (nv[1], nv[2]), (nv[2], nv[0])].contains(&(a, b))
                            });
                            if need_flip {
                                eligible = false;
                            }
                            if !visited[nb] {
                                visited[nb] = true;
                                stack.push(nb);
                            }
                        }
                    }
                }
            }
        }
        if closed {
            open_edges.truncate(edge_start);
            continue;
        }
        if !eligible || open_edges.len() == edge_start {
            open_edges.truncate(edge_start);
            any_still_open = true;
            continue;
        }
        let start = open_tris.len();
        open_tris.extend_from_slice(comp);
        open_spans.push((start, open_tris.len()));
    }
    any_still_open
}

fn pair_edges_1d_sweep(open_edges: &mut [OpenEdge], n_comps: usize) -> Option<Vec<u32>> {
    let mut min_m = [f64::INFINITY; 3];
    let mut max_m = [f64::NEG_INFINITY; 3];
    let mut min_idx = [0usize; 3];
    for (idx, e) in open_edges.iter().enumerate() {
        for k in 0..3 {
            let m = 0.5 * (e.a[k] as f64 + e.b[k] as f64);
            if m < min_m[k] {
                min_m[k] = m;
                min_idx[k] = idx;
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
    for e in open_edges.iter_mut() {
        e.key = 0.5 * (e.a[axis] as f64 + e.b[axis] as f64);
    }

    // O(k) zero-sort fast reject for a single open surface (terrains, sheets).
    if n_comps == 1 {
        let probe_idx = min_idx[axis];
        let probe = open_edges[probe_idx];
        let limit = probe.key + MAX_AXIS_DIFF;
        let mut matches = 0u32;
        for (j, ej) in open_edges.iter().enumerate() {
            if j != probe_idx
                && ej.key <= limit
                && ej.tri != probe.tri
                && close_pts(probe.a, ej.b)
                && close_pts(probe.b, ej.a)
            {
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

    let n = open_edges.len();
    // Reuse the crate's existing `Vec<(usize, usize)>::sort_unstable()`
    // monomorphization instead of instantiating a new sort for `OpenEdge`.
    let mut order: Vec<(usize, usize)> = open_edges
        .iter()
        .enumerate()
        .map(|(i, e)| (f32_sort_key(e.key as f32), i))
        .collect();
    order.sort_unstable();
    let mut partner = vec![UNPAIRED; n];
    let mut work = 0usize;
    for a in 0..n {
        let iu = order[a].1;
        let ei = open_edges[iu];
        let limit_key = f32_sort_key((ei.key + MAX_AXIS_DIFF) as f32);
        let mut b = a + 1;
        while b < n && order[b].0 <= limit_key {
            work += 1;
            if work > PAIR_WORK_BUDGET {
                return None;
            }
            let ju = order[b].1;
            let ej = open_edges[ju];
            if ei.tri != ej.tri && close_pts(ei.a, ej.b) && close_pts(ei.b, ej.a) {
                partner[iu] = if partner[iu] == UNPAIRED { ju as u32 } else { AMBIGUOUS };
                partner[ju] = if partner[ju] == UNPAIRED { iu as u32 } else { AMBIGUOUS };
            }
            b += 1;
        }
    }
    Some(partner)
}

#[inline]
fn f32_sort_key(v: f32) -> usize {
    let b = v.to_bits();
    (if b & 0x8000_0000 != 0 { !b } else { b ^ 0x8000_0000 }) as usize
}

/// True iff `a` and `b` are within `BASE_TOL` (20 µm) after subtracting at
/// most 1 f32 ULP of rounding slack per axis (capped at `MAX_ULP_SLACK`).
#[inline]
fn close_pts(a: [f32; 3], b: [f32; 3]) -> bool {
    let mut dist_sq = 0.0f64;
    for k in 0..3 {
        let diff = (a[k] as f64 - b[k] as f64).abs();
        if diff > MAX_AXIS_DIFF {
            return false;
        }
        let mag = a[k].abs().max(b[k].abs());
        let ulp = ((mag.next_up() - mag) as f64).min(MAX_ULP_SLACK);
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
