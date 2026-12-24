// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Stage 2 closure for components that Stage 1's 10 µm weld grid left open (#15035).
//!
//! Stage 1 welds vertices on a fixed 10 µm world grid, so coincident duplicate
//! vertices 1–15 µm apart (or separated by 1 f32 ULP at large coordinates) can
//! straddle a grid cell boundary depending on placement and leave a closed
//! solid marked open.
//!
//! Stage 2 runs ONLY on consistently-authored, orientable, manifold components
//! that Stage 1 left open. Instead of welding vertices (which can chain or fuse
//! distinct corners of a thin part), it pairs open boundary EDGES directly by
//! opposite endpoint distance using each edge's unrounded `f32` positions:
//! every open edge of a merged group must match a unique opposite-direction
//! partner (`a0 ~ b1 && b0 ~ a1`) within `BASE_TOL` plus per-axis f32 ULP
//! slack. If any edge in a merged group is unpaired or ambiguous, the entire
//! group stays open and untouched, exactly as on Stage 1.

use super::nesting::ClosedSpan;
use crate::kernel::signed_volume::signed_volume6_of;
use crate::Mesh;
use rustc_hash::FxHashMap;

/// Base endpoint tolerance (20 µm): strictly above Stage 1's 10 µm grid cell
/// diagonal (`sqrt(3) * 10 µm ≈ 17.32 µm`), so any gap Stage 1 could weld at
/// one placement is closed at every shift and rotation, while staying well
/// below real thin-part / folded-sheet clearances (100 µm).
const BASE_TOL: f64 = 2.0e-5;
const BASE_TOL_SQ: f64 = BASE_TOL * BASE_TOL;

/// Cap on per-axis f32 ULP slack (62 µm, covering `|coord| < 1024 m` after RTC).
/// Combined with `BASE_TOL`, the maximum per-axis separation is 82 µm, strictly
/// below both the 100 µm midpoint-grid cell width and a 0.1 mm folded sheet.
const MAX_ULP_SLACK: f64 = 6.2e-5;
const MAX_AXIS_DIFF: f64 = BASE_TOL + MAX_ULP_SLACK;

/// Spatial-hash cell scale for open-edge midpoints (100 µm cells > 82 µm max
/// endpoint difference, guaranteeing any valid partner lands in the same cell
/// or one of its 26 immediate neighbors).
const EDGE_GRID_SCALE: f64 = 1.0e4;

const UNPAIRED: u32 = u32::MAX;
const AMBIGUOUS: u32 = u32::MAX - 1;

/// Work cap on edge-pair comparisons per mesh so an adversarial pileup of
/// open edges in one cell cannot degrade to quadratic time.
const PAIR_WORK_BUDGET: usize = 1 << 20;

/// The 13 strictly-forward neighbor offsets of a 3×3×3 cell neighborhood.
/// Checking each occupied cell against itself and these 13 offsets visits
/// every unordered cell pair within Chebyshev distance 1 exactly once.
const FORWARD_OFFSETS: [(i64, i64, i64); 13] = [
    (1, -1, -1), (1, -1, 0), (1, -1, 1),
    (1,  0, -1), (1,  0, 0), (1,  0, 1),
    (1,  1, -1), (1,  1, 0), (1,  1, 1),
    (0,  1, -1), (0,  1, 0), (0,  1, 1),
    (0,  0,  1),
];

type CellKey = (i64, i64, i64);

#[derive(Clone, Copy)]
struct OpenSpan {
    tri_start: usize,
    tri_end: usize,
}

#[derive(Clone, Copy)]
struct OpenEdge {
    comp: u32,
    tri: u32,
    a: [f32; 3],
    b: [f32; 3],
}

/// Pooled scratch for Stage 2 open-edge closure, stored inside `OrientScratch`.
#[derive(Default)]
pub(super) struct CloseOpenScratch {
    /// Boundary `(tri, original_slot)` collected during Stage 1 BFS for the
    /// current component only; untouched on closed components.
    pub(super) comp_boundary: Vec<(u32, u8)>,
    open_tris: Vec<usize>,
    open_spans: Vec<OpenSpan>,
    open_edges: Vec<OpenEdge>,
    cell_head: FxHashMap<CellKey, u32>,
    occupied_cells: Vec<CellKey>,
    edge_next: Vec<u32>,
    partner: Vec<u32>,
    uf_parent: Vec<u32>,
    group_ok: Vec<bool>,
    root_head: Vec<u32>,
    comp_next: Vec<u32>,
}

impl CloseOpenScratch {
    #[inline]
    pub(super) fn clear_for_mesh(&mut self) {
        self.comp_boundary.clear();
        self.open_tris.clear();
        self.open_spans.clear();
        self.open_edges.clear();
    }

    #[inline]
    pub(super) fn is_empty(&self) -> bool {
        self.open_edges.is_empty()
    }

    /// Record one Stage-1 open component eligible for Stage 2 closure and
    /// extract the unrounded `f32` endpoints of its boundary edges.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn record_open_component(&mut self, mesh: &Mesh, comp: &[usize]) {
        let comp_id = self.open_spans.len() as u32;
        let tri_start = self.open_tris.len();
        self.open_tris.extend_from_slice(comp);
        self.open_spans.push(OpenSpan { tri_start, tri_end: self.open_tris.len() });

        let positions = mesh.positions.as_chunks::<3>().0;
        let indices = mesh.indices.as_chunks::<3>().0;
        for &(tri, slot) in &self.comp_boundary {
            let t = indices[tri as usize];
            let (ia, ib) = match slot {
                0 => (t[0], t[1]),
                1 => (t[1], t[2]),
                _ => (t[2], t[0]),
            };
            self.open_edges.push(OpenEdge {
                comp: comp_id,
                tri,
                a: positions[ia as usize],
                b: positions[ib as usize],
            });
        }
        self.comp_boundary.clear();
    }

    /// Attempt to close eligible Stage-1 open components by unique opposite-
    /// direction boundary-edge pairing. Appends closed groups to `closed_tris`
    /// / `closed_spans` and returns `(merged_component_reduction, any_still_open)`.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn close_open_components(
        &mut self,
        closed_tris: &mut Vec<usize>,
        closed_spans: &mut Vec<ClosedSpan>,
        flip: &[bool],
        corners: &dyn Fn(usize, bool) -> [[f64; 3]; 3],
    ) -> (u32, bool) {
        if self.open_edges.len() < 2 {
            return (0, !self.open_spans.is_empty());
        }
        if !self.build_midpoint_grid() || !self.pair_open_edges() {
            return (0, true);
        }
        self.merge_and_emit(closed_tris, closed_spans, flip, corners)
    }

    fn build_midpoint_grid(&mut self) -> bool {
        let n = self.open_edges.len();
        crate::scratch_map::reset_for(&mut self.cell_head, n);
        self.occupied_cells.clear();
        self.edge_next.clear();
        self.edge_next.resize(n, UNPAIRED);

        let mut exact = true;
        for (idx, edge) in self.open_edges.iter().enumerate() {
            let key = edge_midpoint_cell(edge, &mut exact);
            if !exact {
                return false;
            }
            match self.cell_head.entry(key) {
                std::collections::hash_map::Entry::Occupied(mut entry) => {
                    self.edge_next[idx] = *entry.get();
                    *entry.get_mut() = idx as u32;
                }
                std::collections::hash_map::Entry::Vacant(entry) => {
                    entry.insert(idx as u32);
                    self.occupied_cells.push(key);
                }
            }
        }
        true
    }

    fn pair_open_edges(&mut self) -> bool {
        let n = self.open_edges.len();
        self.partner.clear();
        self.partner.resize(n, UNPAIRED);

        let mut work = 0usize;
        for &cell in &self.occupied_cells {
            let head = self.cell_head[&cell];
            // Unordered pairs inside the same cell.
            let mut i = head;
            while i != UNPAIRED {
                let mut j = self.edge_next[i as usize];
                while j != UNPAIRED {
                    if !test_pair(&self.open_edges, &mut self.partner, i, j, &mut work) {
                        return false;
                    }
                    j = self.edge_next[j as usize];
                }
                i = self.edge_next[i as usize];
            }
            // Pairs between this cell and its 13 strictly-forward neighbors.
            for (dx, dy, dz) in FORWARD_OFFSETS {
                let Some(nx) = cell.0.checked_add(dx) else { continue };
                let Some(ny) = cell.1.checked_add(dy) else { continue };
                let Some(nz) = cell.2.checked_add(dz) else { continue };
                let Some(&other_head) = self.cell_head.get(&(nx, ny, nz)) else { continue };
                let mut i = head;
                while i != UNPAIRED {
                    let mut j = other_head;
                    while j != UNPAIRED {
                        if !test_pair(&self.open_edges, &mut self.partner, i, j, &mut work) {
                            return false;
                        }
                        j = self.edge_next[j as usize];
                    }
                    i = self.edge_next[i as usize];
                }
            }
        }
        true
    }

    fn merge_and_emit(
        &mut self,
        closed_tris: &mut Vec<usize>,
        closed_spans: &mut Vec<ClosedSpan>,
        flip: &[bool],
        corners: &dyn Fn(usize, bool) -> [[f64; 3]; 3],
    ) -> (u32, bool) {
        let n_comps = self.open_spans.len();
        self.uf_parent.clear();
        self.uf_parent.extend(0..n_comps as u32);
        self.group_ok.clear();
        self.group_ok.resize(n_comps, true);

        for (ei, edge) in self.open_edges.iter().enumerate() {
            let p = self.partner[ei];
            if p < AMBIGUOUS && self.partner[p as usize] == ei as u32 {
                uf_union(&mut self.uf_parent, edge.comp, self.open_edges[p as usize].comp);
            } else {
                self.group_ok[edge.comp as usize] = false;
            }
        }

        // Propagate rejection to each group's root and collect members in
        // ascending component order (reverse insertion into per-root lists).
        self.root_head.clear();
        self.root_head.resize(n_comps, UNPAIRED);
        self.comp_next.clear();
        self.comp_next.resize(n_comps, UNPAIRED);
        for c in (0..n_comps).rev() {
            let r = uf_find(&mut self.uf_parent, c as u32) as usize;
            if !self.group_ok[c] {
                self.group_ok[r] = false;
            }
            self.comp_next[c] = self.root_head[r];
            self.root_head[r] = c as u32;
        }

        let mut merged_reduction = 0u32;
        let mut any_still_open = false;
        for r in 0..n_comps {
            let head = self.root_head[r];
            if head == UNPAIRED {
                continue;
            }
            if !self.group_ok[r] {
                any_still_open = true;
                continue;
            }
            let (members, tri_count) = self.group_sizes(head);
            if tri_count <= 1 {
                any_still_open = true;
                continue;
            }
            let span_start = closed_tris.len();
            let mut cur = head;
            while cur != UNPAIRED {
                let span = self.open_spans[cur as usize];
                closed_tris.extend_from_slice(&self.open_tris[span.tri_start..span.tri_end]);
                cur = self.comp_next[cur as usize];
            }
            let group_tris = &closed_tris[span_start..];
            let vol6 = signed_volume6_of(group_tris.iter().map(|&t| corners(t, false)));
            closed_spans.push(ClosedSpan::new(span_start, group_tris, flip, vol6));
            merged_reduction += members - 1;
        }
        (merged_reduction, any_still_open)
    }

    fn group_sizes(&self, head: u32) -> (u32, usize) {
        let mut members = 0u32;
        let mut tri_count = 0usize;
        let mut cur = head;
        while cur != UNPAIRED {
            let span = self.open_spans[cur as usize];
            members += 1;
            tri_count += span.tri_end - span.tri_start;
            cur = self.comp_next[cur as usize];
        }
        (members, tri_count)
    }
}

#[inline]
fn edge_midpoint_cell(edge: &OpenEdge, exact: &mut bool) -> CellKey {
    let mx = 0.5 * (edge.a[0] as f64 + edge.b[0] as f64);
    let my = 0.5 * (edge.a[1] as f64 + edge.b[1] as f64);
    let mz = 0.5 * (edge.a[2] as f64 + edge.b[2] as f64);
    (
        crate::grid::round_i64_exact(mx * EDGE_GRID_SCALE, exact),
        crate::grid::round_i64_exact(my * EDGE_GRID_SCALE, exact),
        crate::grid::round_i64_exact(mz * EDGE_GRID_SCALE, exact),
    )
}

#[inline]
fn test_pair(
    edges: &[OpenEdge],
    partner: &mut [u32],
    i: u32,
    j: u32,
    work: &mut usize,
) -> bool {
    *work += 1;
    if *work > PAIR_WORK_BUDGET {
        return false;
    }
    let (iu, ju) = (i as usize, j as usize);
    if partner[iu] == AMBIGUOUS && partner[ju] == AMBIGUOUS {
        return true;
    }
    let (e0, e1) = (&edges[iu], &edges[ju]);
    if e0.tri != e1.tri && close_pts(e0.a, e1.b) && close_pts(e0.b, e1.a) {
        partner[iu] = if partner[iu] == UNPAIRED { j } else { AMBIGUOUS };
        partner[ju] = if partner[ju] == UNPAIRED { i } else { AMBIGUOUS };
    }
    true
}

/// True iff `a` and `b` are within `BASE_TOL` (20 µm) after subtracting at
/// most 1 f32 ULP of rounding slack per axis (capped at `MAX_ULP_SLACK`).
#[inline]
fn close_pts(a: [f32; 3], b: [f32; 3]) -> bool {
    let mut dist_sq = 0.0f64;
    for k in 0..3 {
        let diff = (a[k] as f64 - b[k] as f64).abs();
        if diff.is_nan() || diff > MAX_AXIS_DIFF {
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
