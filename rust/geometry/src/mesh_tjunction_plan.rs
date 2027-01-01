// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Planning half of the T-junction repair: which long edges of the dropped
//! slivers are split, and at which apexes.

use super::edges::{key_of, Edges, Key, Table, NONE};
use super::{pos_of, Mesh, Repair};
use crate::math::v3;

/// The apexes to split at, by the number of the long edge.
#[derive(Default)]
struct Splits {
    /// Sorted by edge, then along it from its min key to its max key.
    apexes: Vec<Apex>,
    /// By edge, where its apexes start and end. Without any, the two are equal.
    range: Vec<[u32; 2]>,
    /// How many edges have apexes.
    edges: usize,
}

impl Splits {
    fn at(&self, edge: u32) -> &[Apex] {
        self.range.get(edge as usize).map_or(&[], |&[from, to]| &self.apexes[from as usize..to as usize])
    }
}

/// The long edges to split.
pub(super) struct Plan {
    /// By the edge as it is spelled.
    spelled: Splits,
    /// By the edge with `-0.0` read as `+0.0`. Left empty when no vertex on a
    /// long edge has a `-0.0`, since both would be the same, and for
    /// `ExactIndexed`: that repair may only reuse a face's own apex, never one
    /// from another face.
    folded: Splits,
    /// Which of the two this pass reads.
    pub(super) fold: bool,
    refused: Vec<u32>,
    /// Splitting connects an apex to the opposite corner twice. A diagonal
    /// already paired on the kept surface would then have four faces.
    /// By folded sliver corner, the first kept face there. Each link holds
    /// the previous link and the outgoing and incoming neighbours in face order.
    first: Vec<usize>,
    links: Vec<(usize, u32, u32)>,
}

impl Plan {
    /// What to split for the dropped `slivers`, when the triangles that `stay`
    /// are kept.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn new(
        mesh: &Mesh,
        edges: &Edges,
        stay: &[bool],
        slivers: &[u32],
        h_eps: f64,
        repair: Repair,
    ) -> Self {
        let spelled = long_edges(mesh, edges.table(false), slivers, h_eps, false);
        let negative_zero = repair != Repair::ExactIndexed && !edges.negative.is_empty() && {
            let table = edges.table(true);
            let mut on_long_edge = vec![false; table.ends.len() * 2];
            for apex in &spelled {
                for i in [apex.source.0, apex.source.1, apex.source.2] {
                    on_long_edge[table.place(i) as usize] = true;
                }
            }
            edges.negative.iter().any(|&i| on_long_edge[table.place(i) as usize])
        };
        let folded = if negative_zero {
            valid_splits(edges.table(true), stay, long_edges(mesh, edges.table(true), slivers, h_eps, true))
        } else {
            Splits::default()
        };
        let spelled = valid_splits(edges.table(false), stay, spelled);
        let mut first = Vec::new();
        let mut links = Vec::new();
        if matches!(repair, Repair::Watertight | Repair::WatertightDeep | Repair::SourceWatertight)
            && (spelled.edges != 0 || folded.edges != 0)
        {
            let table = edges.table(true);
            // Only a sliver corner can be the apex of a proposed split.
            first.resize(table.ends.len() * 2, usize::MAX);
            for (tri, &keep) in mesh.indices.chunks_exact(3).zip(stay) {
                if keep {
                    for i in 0..3 {
                        let place = table.place(tri[i]);
                        if place != NONE {
                            let head = &mut first[place as usize];
                            links.push((*head, tri[(i + 1) % 3], tri[(i + 2) % 3]));
                            *head = links.len() - 1;
                        }
                    }
                }
            }
        }
        Self { spelled, folded, fold: false, refused: Vec::new(), first, links }
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn already_paired(&self, mesh: &Mesh, apex_place: u32, opposite: u32) -> bool {
        let Some(mut index) = self.first.get(apex_place as usize).copied() else { return false };
        let key = key_of(mesh, opposite, true);
        let (mut forward, mut reverse) = (false, false);
        while let Some(&(next, out, into)) = self.links.get(index) {
            forward |= key_of(mesh, out, true) == key;
            reverse |= key_of(mesh, into, true) == key;
            if forward && reverse {
                return true;
            }
            index = next;
        }
        false
    }

    /// Look edges up folded from now on, or `false` when no folded edge is left.
    pub(super) fn start_folded_pass(&mut self) -> bool {
        self.fold = true;
        self.folded.edges > 0
    }

    /// Note that a triangle could not be split at the folded `edge`. A refusal
    /// at an edge as spelled leaves that triangle whole and no more.
    pub(super) fn refuse(&mut self, edge: u32) {
        if self.fold {
            self.refused.push(edge);
        }
    }

    /// Drop the lists refused in this pass, and whether there were any.
    pub(super) fn drop_refused(&mut self) -> bool {
        let any = !self.refused.is_empty();
        for edge in self.refused.drain(..) {
            let [from, to] = &mut self.folded.range[edge as usize];
            if from != to {
                *to = *from;
                self.folded.edges -= 1;
            }
        }
        any
    }

    /// The apexes to split `edge` at in this pass, sorted from its min key to
    /// its max key.
    ///
    /// The edges as spelled come first. Two closed solids back to back can
    /// spell their shared edge differently, each with its own apexes; splitting
    /// both at one folded list would open both. The folded edges are for what
    /// that pass leaves whole.
    #[inline]
    pub(super) fn apexes(&self, edge: u32) -> &[Apex] {
        if self.fold {
            self.folded.at(edge)
        } else {
            self.spelled.at(edge)
        }
    }
}

/// One dropped sliver's apex on its long edge.
#[derive(Clone, Copy)]
pub(super) struct Apex {
    /// The number of the long edge.
    edge: u32,
    key: Key,
    /// Parameter along the canonical (min key → max key) long edge.
    pub(super) t: f64,
    /// `(lo, hi, apex)` vertex indices of the sliver that contributed it,
    /// `lo`/`hi` in canonical edge order, so a triangle sharing the sliver's
    /// own edge indices can reuse the apex index.
    pub(super) source: (u32, u32, u32),
    /// Joined to its neighbour on the long edge by an edge the output will
    /// have; only such apexes are split at.
    valid: bool,
}

/// Each T-vertex sliver names a long edge and an apex strictly inside it. They
/// come sorted by edge, then along it.
/// Coincident-pair needles (apex within `h_eps` of an end) are left alone:
/// their crack is sub-grid, and a split there would make a new needle.
/// `fold` picks the keys, see [`key_of`].
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn long_edges(mesh: &Mesh, table: &Table, slivers: &[u32], h_eps: f64, fold: bool) -> Vec<Apex> {
    let mut apexes: Vec<Apex> = Vec::with_capacity(slivers.len());
    for &k in slivers {
        let tri = mesh.triangle(k);
        let p = tri.map(|i| pos_of(mesh, i));
        let len = [
            v3::dist(p[0], p[1]),
            v3::dist(p[1], p[2]),
            v3::dist(p[2], p[0]),
        ];
        let i = (0..3).fold(0, |m, e| if len[e] > len[m] { e } else { m });
        let (a, c, m) = (tri[i], tri[(i + 1) % 3], tri[(i + 2) % 3]);
        let (pa, pc, pm) = (p[i], p[(i + 1) % 3], p[(i + 2) % 3]);
        if v3::dist(pa, pm) < h_eps || v3::dist(pc, pm) < h_eps {
            continue;
        }
        let (lo, hi, plo, phi) = if key_of(mesh, a, fold) <= key_of(mesh, c, fold) {
            (a, c, pa, pc)
        } else {
            (c, a, pc, pa)
        };
        let d = [phi[0] - plo[0], phi[1] - plo[1], phi[2] - plo[2]];
        let l2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        let t = ((pm[0] - plo[0]) * d[0] + (pm[1] - plo[1]) * d[1] + (pm[2] - plo[2]) * d[2]) / l2;
        if !(t > 0.0 && t < 1.0) {
            continue;
        }
        let edge = table.sides[k as usize][i];
        apexes.push(Apex { edge, key: key_of(mesh, m, fold), t, source: (lo, hi, m), valid: false });
    }
    // Of several slivers with one apex on an edge, the first in the mesh counts.
    #[cfg(not(target_arch = "wasm32"))]
    apexes.sort_by(apex_order);
    #[cfg(target_arch = "wasm32")]
    sort_apexes(&mut apexes);
    apexes.dedup_by_key(|a| (a.edge, a.key));
    apexes
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn apex_order(x: &Apex, y: &Apex) -> std::cmp::Ordering {
    x.edge.cmp(&y.edge).then(x.t.total_cmp(&y.t)).then(x.key.cmp(&y.key))
}

// Avoid a separate driftsort instantiation for Apex in the browser. Merge
// from the rightmost runs so the left run always fits in half the input.
// Taking the left apex on ties preserves the source indices used by dedup.
#[cfg(any(target_arch = "wasm32", test))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn sort_apexes(apexes: &mut [Apex]) {
    if apexes.windows(2).all(|w| !apex_order(&w[0], &w[1]).is_gt()) {
        return;
    }
    let mut left = Vec::with_capacity(apexes.len() / 2);
    let mut width = 1;
    while width < apexes.len() {
        for run in apexes.rchunks_mut(2 * width) {
            if run.len() <= width {
                continue;
            }
            let mid = run.len() - width;
            if !apex_order(&run[mid - 1], &run[mid]).is_gt() {
                continue;
            }
            left.clear();
            left.extend_from_slice(&run[..mid]);
            let (mut i, mut j) = (0, mid);
            while i < mid {
                // Until the left run is exhausted the write stays before j.
                let dst = i + (j - mid);
                if j < run.len() && apex_order(&run[j], &left[i]).is_lt() {
                    run[dst] = run[j];
                    j += 1;
                } else {
                    run[dst] = left[i];
                    i += 1;
                }
            }
        }
        width *= 2;
    }
}

/// Only a real T-junction opens the surface: the apex is joined to its
/// neighbour in the chain A, M1, .., Mk, C by an edge that will exist in the
/// output — a kept triangle's edge, or the long edge of another sliver that is
/// itself being repaired (earcut fans a run of collinear points into NESTED
/// slivers: A-C split at M, then A-M split at M'). Grown to a fixpoint; it only
/// ever adds edges, so it terminates. An apex kept triangles merely touch
/// elsewhere is left alone: splitting A-C there would trade one open edge for
/// two.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn valid_splits(table: &Table, stay: &[bool], mut apexes: Vec<Apex>) -> Splits {
    if apexes.is_empty() {
        return Splits::default();
    }
    let mut joined = vec![false; table.ends.len()];
    for (sides, _) in table.sides.iter().zip(stay).filter(|&(_, &stays)| stays) {
        for &edge in sides {
            if let Some(joined) = joined.get_mut(edge as usize) {
                *joined = true;
            }
        }
    }
    loop {
        let mut grew = false;
        for on_edge in apexes.chunk_by_mut(|x, y| x.edge == y.edge) {
            let (lo, hi) = (table.place(on_edge[0].source.0), table.place(on_edge[0].source.1));
            for i in 0..on_edge.len() {
                if on_edge[i].valid {
                    continue;
                }
                let place = |i: usize| on_edge.get(i).map(|a| table.place(a.source.2));
                let here = table.place(on_edge[i].source.2);
                let is_joined = |to: u32| joined.get(table.between(here, to) as usize) == Some(&true);
                if is_joined(place(i.wrapping_sub(1)).unwrap_or(lo)) || is_joined(place(i + 1).unwrap_or(hi)) {
                    on_edge[i].valid = true;
                    grew = true;
                }
            }
            let edge = on_edge[0].edge as usize;
            if !joined[edge] && on_edge.iter().any(|a| a.valid) {
                joined[edge] = true;
                grew = true;
            }
        }
        if !grew {
            break;
        }
    }
    apexes.retain(|a| a.valid);
    let mut range = vec![[0; 2]; table.ends.len()];
    let mut edges = 0;
    for (i, apex) in apexes.iter().enumerate() {
        let [from, to] = &mut range[apex.edge as usize];
        if from == to {
            *from = i as u32;
            edges += 1;
        }
        *to = i as u32 + 1;
    }
    Splits { apexes, range, edges }
}

#[test]
fn void_host_apex_sort_keeps_first_source_on_ties_14763() {
    // Equal keys with different source indices must survive in encounter
    // order, including where a partial run meets a full one.
    let mut input = Vec::new();
    for i in 0..=129u32 {
        let mut expected = input.clone();
        expected.sort_by(|x: &Apex, y| {
            x.edge.cmp(&y.edge).then(x.t.total_cmp(&y.t)).then(x.key.cmp(&y.key))
        });
        let mut actual = input.clone();
        sort_apexes(&mut actual);
        assert!(actual.iter().map(|a| a.source).eq(expected.iter().map(|a| a.source)));
        input.push(Apex {
            edge: i % 3,
            key: [i % 5, 0, 0],
            t: if i.is_multiple_of(2) { 0.75 } else { 0.25 },
            source: (0, 1, i + 2),
            valid: false,
        });
    }
}
