// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Planning half of the T-junction repair: which long edges of the dropped
//! slivers are split, and at which apexes.

use super::{pos_of, Mesh, Repair};
use crate::math::v3;
use rustc_hash::{FxHashMap, FxHashSet};

pub(super) type Key = [u32; 3];

/// The apexes to split at, by long edge.
type Splits = FxHashMap<(Key, Key), Vec<Apex>>;

/// Canonical (sorted) form of an undirected edge.
pub(super) fn canon(a: Key, b: Key) -> (Key, Key) {
    if a <= b {
        (a, b)
    } else {
        (b, a)
    }
}

/// `c`'s bits, with `-0.0` folded to `+0.0`, so a shared corner one face
/// spells `-0.0` (a negated or mirrored coordinate) still meets its
/// neighbour's `+0.0` on the long edge. Not folded for `ExactIndexed`: it can
/// only reuse a face's own apex, and folding would merge the long edges of two
/// faces into one entry that keeps the first face's apex alone.
fn key_bits(c: f32, repair: Repair) -> u32 {
    let bits = c.to_bits();
    if bits == 0x8000_0000 && repair != Repair::ExactIndexed {
        0
    } else {
        bits
    }
}

/// Vertex `i`'s identity across faces: the [`key_bits`] of its position.
fn key_of(mesh: &Mesh, i: u32, repair: Repair) -> Key {
    let b = i as usize * 3;
    [
        mesh.positions[b],
        mesh.positions[b + 1],
        mesh.positions[b + 2],
    ]
    .map(|c| key_bits(c, repair))
}

/// Every source vertex's [`key_of`], taken once in one pass (the split keys
/// each vertex many times). An appended apex copy is keyed directly.
pub(super) struct Keys(Vec<u32>, Repair);

impl Keys {
    fn new(mesh: &Mesh, repair: Repair) -> Self {
        let whole = mesh.positions.len() / 3 * 3;
        Self(
            mesh.positions[..whole]
                .iter()
                .map(|&c| key_bits(c, repair))
                .collect(),
            repair,
        )
    }

    pub(super) fn of(&self, mesh: &Mesh, i: u32) -> Key {
        let b = i as usize * 3;
        self.0
            .get(b..b + 3)
            .map_or_else(|| key_of(mesh, i, self.1), |k| [k[0], k[1], k[2]])
    }
}

/// The long edges to split, the vertex keys, and which source vertices lie on
/// some chain (an appended apex copy is past the end and counts as on one).
pub(super) struct Plan {
    pub(super) splits: Splits,
    pub(super) keys: Keys,
    on_chain: Vec<bool>,
}

impl Plan {
    /// What to split for the dropped `slivers`, or `None` when nothing is.
    pub(super) fn new(
        mesh: &Mesh,
        kept: &[u32],
        slivers: &[[u32; 3]],
        h_eps: f64,
        repair: Repair,
    ) -> Option<Self> {
        let long_edges = long_edges(mesh, slivers, h_eps, repair);
        if long_edges.is_empty() {
            return None;
        }
        // Only vertices on some chain can take part in a split; mark them once so
        // the rest of the mesh costs one key per vertex, not six per triangle.
        let keys = Keys::new(mesh, repair);
        let chain_keys: FxHashSet<Key> = long_edges.iter().flat_map(LongEdge::chain).collect();
        let on_chain: Vec<bool> = (0..mesh.positions.len() as u32 / 3)
            .map(|i| chain_keys.contains(&keys.of(mesh, i)))
            .collect();

        let splits = valid_splits(mesh, kept, &on_chain, long_edges, &keys);
        if splits.is_empty() {
            return None;
        }
        Some(Self {
            splits,
            keys,
            on_chain,
        })
    }

    pub(super) fn on_chain(&self, i: u32) -> bool {
        self.on_chain.get(i as usize).copied().unwrap_or(true)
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
/// Insertion order, never hash order, decides the output.
fn long_edges(mesh: &Mesh, slivers: &[[u32; 3]], h_eps: f64, repair: Repair) -> Vec<LongEdge> {
    let mut long_edges: Vec<LongEdge> = Vec::new();
    let mut index_of: FxHashMap<(Key, Key), usize> = FxHashMap::default();
    for tri in slivers {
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
        let (ka, kc) = (key_of(mesh, a, repair), key_of(mesh, c, repair));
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
            key: key_of(mesh, m, repair),
            t,
            source: (lo, hi, m),
            valid: false,
        };
        let list = &mut long_edges[slot].apexes;
        if !list.iter().any(|x| x.key == apex.key) {
            list.push(apex);
        }
    }
    for le in &mut long_edges {
        le.apexes
            .sort_by(|x, y| x.t.total_cmp(&y.t).then(x.key.cmp(&y.key)));
    }
    long_edges
}

/// Only a real T-junction opens the surface: the apex is joined to its
/// neighbour in the chain A, M1, .., Mk, C by an edge that will exist in the
/// output — a kept triangle's edge, or the long edge of another sliver that is
/// itself being repaired (earcut fans a run of collinear points into NESTED
/// slivers: A-C split at M, then A-M split at M'). Grown to a fixpoint; it only
/// ever adds edges, so it terminates. An apex kept triangles merely touch
/// elsewhere is left alone: splitting A-C there would trade one open edge for
/// two.
fn valid_splits(
    mesh: &Mesh,
    kept: &[u32],
    on_chain: &[bool],
    mut long_edges: Vec<LongEdge>,
    keys: &Keys,
) -> Splits {
    let mut joined: FxHashSet<(Key, Key)> = FxHashSet::default();
    for t in kept.chunks_exact(3) {
        for (u, v) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            if on_chain[u as usize] && on_chain[v as usize] {
                joined.insert(canon(keys.of(mesh, u), keys.of(mesh, v)));
            }
        }
    }
    let chains: Vec<Vec<Key>> = long_edges.iter().map(LongEdge::chain).collect();
    loop {
        let mut grew = false;
        for (le, chain) in long_edges.iter_mut().zip(&chains) {
            for i in 1..chain.len() - 1 {
                let apex = &mut le.apexes[i - 1];
                if !apex.valid
                    && (joined.contains(&canon(chain[i - 1], chain[i]))
                        || joined.contains(&canon(chain[i], chain[i + 1])))
                {
                    apex.valid = true;
                    grew = true;
                }
            }
            if le.apexes.iter().any(|a| a.valid) && joined.insert(le.edge) {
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
