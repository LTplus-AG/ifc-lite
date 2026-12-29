// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Planning half of the T-junction repair: which long edges of the dropped
//! slivers are split, and at which apexes.

use super::sides::{grid_split_sides, GridWalk};
use super::{height, pos_of, Mesh, Repair};
use crate::math::v3;
use rustc_hash::{FxHashMap, FxHashSet};

pub(super) type Key = [u32; 3];

/// An undirected edge, its ends in canonical order.
pub(super) type Side = (Key, Key);

/// The apexes to split at, by long edge.
pub(super) type Splits = FxHashMap<Side, Vec<Apex>>;

/// Canonical (sorted) form of an undirected edge.
pub(super) fn canon(a: Key, b: Key) -> Side {
    if a <= b {
        (a, b)
    } else {
        (b, a)
    }
}

/// `key` with every `-0.0` read as `+0.0`. Both spell the same point; a negated
/// or mirrored coordinate can have either.
fn folded(key: Key) -> Key {
    key.map(|bits| if bits == 0x8000_0000 { 0 } else { bits })
}

/// Vertex `i`'s identity across faces: its position's bits, [`folded`] or as
/// they are spelled.
fn key_of(mesh: &Mesh, i: u32, fold: bool) -> Key {
    let b = i as usize * 3;
    let p = [
        mesh.positions[b],
        mesh.positions[b + 1],
        mesh.positions[b + 2],
    ];
    let key = p.map(f32::to_bits);
    if fold {
        folded(key)
    } else {
        key
    }
}

/// The long edges to split, and which source vertices lie on some chain (an
/// appended apex copy is past the end and counts as on one).
pub(super) struct Plan {
    /// By the edge as it is spelled.
    spelled: Splits,
    /// By the [`folded`] edge. Left empty when no vertex on a chain has a
    /// `-0.0`, since both maps would be the same, and for `ExactIndexed`: that
    /// repair may only reuse a face's own apex, never one from another face.
    folded: Splits,
    on_chain: Vec<bool>,
    /// Which of the two this pass reads.
    fold: bool,
    refused: Vec<Side>,
    /// Whether some apex is a kept corner. Then a triangle is split along
    /// `only` these sides; see [`Plan::start_triangle`].
    corners: bool,
    only: Option<Vec<Side>>,
}

impl Plan {
    /// What to split for the dropped `slivers`, or `None` when nothing is.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn new(
        mesh: &Mesh,
        kept: &[u32],
        slivers: &[([u32; 3], bool)],
        h_eps: f64,
        repair: Repair,
    ) -> Option<Self> {
        let edges = long_edges(mesh, slivers, h_eps, false);
        if edges.is_empty() {
            return None;
        }
        // Only vertices on some chain can take part in a split; mark them once so
        // the rest of the mesh costs one key per vertex, not six per triangle.
        let read = |key: Key| {
            if repair == Repair::ExactIndexed {
                key
            } else {
                folded(key)
            }
        };
        let chain_keys: FxHashSet<Key> = edges.iter().flat_map(LongEdge::chain).map(read).collect();
        let mut negative_zero = false;
        let on_chain: Vec<bool> = (0..mesh.positions.len() as u32 / 3)
            .map(|i| {
                let spelled = key_of(mesh, i, false);
                let on = chain_keys.contains(&read(spelled));
                negative_zero |= on && read(spelled) != spelled;
                on
            })
            .collect();

        let thin = if repair == Repair::Source { h_eps } else { 0.0 };
        let spelled = valid_splits(mesh, kept, &on_chain, edges, thin, false);
        let folded = if negative_zero {
            let edges = long_edges(mesh, slivers, h_eps, true);
            valid_splits(mesh, kept, &on_chain, edges, thin, true)
        } else {
            Splits::default()
        };
        let mut apexes = spelled.values().chain(folded.values()).flatten();
        if apexes.clone().all(|a| a.kept) {
            return None; // nothing to split at
        }
        let corners = apexes.any(|a| a.kept);
        Some(Self {
            spelled,
            folded,
            on_chain,
            fold: false,
            refused: Vec::new(),
            corners,
            only: None,
        })
    }

    pub(super) fn on_chain(&self, i: u32) -> bool {
        self.on_chain.get(i as usize).copied().unwrap_or(true)
    }

    /// Look edges up folded from now on, or `false` when no folded edge is left.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn start_folded_pass(&mut self) -> bool {
        self.fold = true;
        !self.folded.is_empty()
    }

    /// Kept corners are left out of a split, but `tri` must not be split where
    /// the grid-based cleanup, which counts every apex, refuses to: a neighbour
    /// would open that is closed without them. Its refusals count here too,
    /// except those of a kept corner itself, which that cleanup drops.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn start_triangle(&mut self, mesh: &Mesh, tri: [u32; 3], h_eps: f64) {
        if !self.corners {
            return;
        }
        let splits = if self.fold { &self.folded } else { &self.spelled };
        let GridWalk { split, refused } = grid_split_sides(splits, tri.map(|i| key_of(mesh, i, self.fold)), h_eps);
        self.only = Some(split);
        let [a, b, c] = tri.map(|i| pos_of(mesh, i));
        if self.fold && height(a, b, c).is_some_and(|h| h >= h_eps) {
            self.refused.extend(refused);
        }
    }

    /// Note that a triangle could not be split at the folded edge `u`-`v`. A
    /// refusal at an edge as spelled leaves that triangle whole and no more.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn refuse(&mut self, mesh: &Mesh, u: u32, v: u32) {
        if self.fold {
            let edge = canon(key_of(mesh, u, true), key_of(mesh, v, true));
            self.refused.push(edge);
        }
    }

    /// Drop the lists refused in this pass, and whether there were any.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn drop_refused(&mut self) -> bool {
        for edge in &self.refused {
            self.folded.remove(edge);
        }
        let any = !self.refused.is_empty();
        self.refused.clear();
        any
    }

    /// The dropped apexes to split edge `u`-`v` at in this pass, sorted from its min key
    /// to its max key, and whether `u` is the min key.
    ///
    /// The edges as spelled come first. Two closed solids back to back can
    /// spell their shared edge differently, each with its own apexes; splitting
    /// both at one folded list would open both. The folded edges are for what
    /// that pass leaves whole.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn apexes(&self, mesh: &Mesh, u: u32, v: u32) -> Option<(Vec<Apex>, bool)> {
        // A split edge joins two chain vertices; skip keying any other.
        if !self.on_chain(u) || !self.on_chain(v) {
            return None;
        }
        let splits = if self.fold {
            &self.folded
        } else {
            &self.spelled
        };
        let (ku, kv) = (key_of(mesh, u, self.fold), key_of(mesh, v, self.fold));
        let side = canon(ku, kv);
        let list = splits.get(&side)?;
        if self.only.as_ref().is_some_and(|only| !only.contains(&side)) {
            return None;
        }
        let dropped: Vec<Apex> = list.iter().filter(|a| !a.kept).copied().collect();
        (!dropped.is_empty()).then_some((dropped, ku <= kv))
    }
}

/// One dropped sliver's apex on its long edge.
#[derive(Clone, Copy)]
pub(super) struct Apex {
    pub(super) key: Key,
    /// Parameter along the canonical (min key → max key) long edge.
    pub(super) t: f64,
    /// `(lo, hi, apex)` vertex indices of the sliver that contributed it,
    /// `lo`/`hi` in canonical edge order, so a triangle sharing the sliver's
    /// own edge indices can reuse the apex index.
    pub(super) source: (u32, u32, u32),
    /// Joined to its neighbour on the long edge by an edge the output will
    /// have; only such apexes are split at.
    valid: bool,
    /// Named by kept authored corners alone, whose own edges stand in for the
    /// split. It still counts where the grid-based cleanup would refuse one.
    pub(super) kept: bool,
}

/// A long edge and the apexes on it, sorted along the edge.
struct LongEdge {
    edge: (Key, Key),
    apexes: Vec<Apex>,
}

impl LongEdge {
    /// `edge.0, apex keys.., edge.1`.
    fn chain(&self) -> Vec<Key> {
        std::iter::once(self.edge.0)
            .chain(self.apexes.iter().map(|a| a.key))
            .chain(std::iter::once(self.edge.1))
            .collect()
    }
}

/// Each T-vertex sliver names a long edge and an apex strictly inside it.
/// Coincident-pair needles (apex within `h_eps` of an end) are left alone:
/// their crack is sub-grid, and a split there would make a new needle.
/// Insertion order, never hash order, decides the output. `fold` picks the keys,
/// see [`key_of`].
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn long_edges(mesh: &Mesh, slivers: &[([u32; 3], bool)], h_eps: f64, fold: bool) -> Vec<LongEdge> {
    let mut long_edges: Vec<LongEdge> = Vec::new();
    let mut index_of: FxHashMap<(Key, Key), usize> = FxHashMap::default();
    for (tri, corner) in slivers {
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
        let (ka, kc) = (key_of(mesh, a, fold), key_of(mesh, c, fold));
        let (lo, hi, plo, phi) = if ka <= kc {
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
        let edge = canon(ka, kc);
        let slot = *index_of.entry(edge).or_insert_with(|| {
            long_edges.push(LongEdge {
                edge,
                apexes: Vec::new(),
            });
            long_edges.len() - 1
        });
        let apex = Apex {
            key: key_of(mesh, m, fold),
            t,
            source: (lo, hi, m),
            valid: false,
            kept: *corner,
        };
        let list = &mut long_edges[slot].apexes;
        match list.iter_mut().find(|x| x.key == apex.key) {
            Some(known) => known.kept &= corner,
            None => list.push(apex),
        }
    }
    for le in &mut long_edges {
        sort_apexes(&mut le.apexes);
    }
    long_edges
}

fn sort_apexes(apexes: &mut [Apex]) {
    for i in 1..apexes.len() {
        let mut j = i;
        while j > 0
            && apexes[j - 1]
                .t
                .total_cmp(&apexes[j].t)
                .then(apexes[j - 1].key.cmp(&apexes[j].key))
                .is_gt()
        {
            apexes.swap(j - 1, j);
            j -= 1;
        }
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
///
/// Neither does a kept authored corner, lower than `thin`, prove such an edge:
/// splitting there pulls a side onto a corner a few micrometres away, which can
/// lay it along a side the surface already has (#14343).
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn valid_splits(
    mesh: &Mesh,
    kept: &[u32],
    on_chain: &[bool],
    mut long_edges: Vec<LongEdge>,
    thin: f64,
    fold: bool,
) -> Splits {
    let chains: Vec<Vec<Key>> = long_edges.iter().map(LongEdge::chain).collect();
    // The only edges asked for below, so no others are measured and stored.
    // Reuses `FxHashMap<Side, usize>` (0 = link, 1 = joined) to avoid a second
    // 24-byte-key `FxHashSet<Side>` table in WASM.
    let mut link_state: FxHashMap<Side, usize> =
        chains.iter().flat_map(|c| c.windows(2)).map(|l| (canon(l[0], l[1]), 0)).collect();
    for t in kept.chunks_exact(3) {
        if t.iter().filter(|&&i| on_chain[i as usize]).count() < 2 {
            continue; // no edge can lie on a chain
        }
        let mut tall = thin <= 0.0;
        for (u, v) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            if !on_chain[u as usize] || !on_chain[v as usize] {
                continue;
            }
            let side = canon(key_of(mesh, u, fold), key_of(mesh, v, fold));
            let Some(state) = link_state.get_mut(&side) else {
                continue;
            };
            if !tall {
                let [a, b, c] = [t[0], t[1], t[2]].map(|i| pos_of(mesh, i));
                if height(a, b, c).is_none_or(|h| h < thin) {
                    break;
                }
                tall = true;
            }
            *state = 1;
        }
    }
    loop {
        let mut grew = false;
        for (le, chain) in long_edges.iter_mut().zip(&chains) {
            for i in 1..chain.len() - 1 {
                let apex = &mut le.apexes[i - 1];
                if !apex.valid
                    && (link_state.get(&canon(chain[i - 1], chain[i])) == Some(&1)
                        || link_state.get(&canon(chain[i], chain[i + 1])) == Some(&1))
                {
                    apex.valid = true;
                    grew = true;
                }
            }
            if le.apexes.iter().any(|a| a.valid) && link_state.insert(le.edge, 1) != Some(1) {
                grew = true;
            }
        }
        if !grew {
            break;
        }
    }
    long_edges
        .into_iter()
        .filter_map(|le| {
            let valid: Vec<Apex> = le.apexes.into_iter().filter(|a| a.valid).collect();
            (!valid.is_empty()).then_some((le.edge, valid))
        })
        .collect()
}
