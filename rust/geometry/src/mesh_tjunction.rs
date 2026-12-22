// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The sliver rule shared by [`Mesh::drop_thin_triangles`] and the T-junction
//! repair behind [`Mesh::clean_degenerate_watertight`] (#5313).
//!
//! A sub-grid collinear sliver (A, C, M) carries no area, so dropping it is
//! visually lossless. It is not always topologically lossless: when M is a
//! real vertex of the neighbouring triangles (an extrusion's side walls A-M and
//! M-C, the next face of a brep), the neighbours end at M while the triangle
//! across AC ends at A and C, and the surface is open along A-M-C. The repair
//! splits the kept triangle across AC at M.

use super::Mesh;
use crate::math::v3;
use rustc_hash::{FxHashMap, FxHashSet};

type Key = [u32; 3];

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Repair { None, Watertight, ExactIndexed }

impl Mesh {
    /// Index-only source cleanup, retaining exact collinear boundary subdivisions
    /// only when the neighbouring face shares the original edge indices (#7292).
    /// Positions, normals and parallel vertex buffers are never extended or moved.
    pub(crate) fn clean_degenerate_exact_indexed(&mut self) {
        self.drop_thin_triangles_inner(crate::kernel::mesh_bridge::SNAP_GRID, Repair::ExactIndexed);
    }

    pub(super) fn drop_thin_triangles_inner(&mut self, h_eps: f64, repair: Repair) {
        if self.indices.len() < 3 {
            return;
        }
        let vertex_count = self.positions.len() / 3;
        let mut kept = Vec::with_capacity(self.indices.len());
        let mut slivers: Vec<[u32; 3]> = Vec::new();
        for tri in self.indices.chunks_exact(3) {
            if (tri[0] as usize) >= vertex_count
                || (tri[1] as usize) >= vertex_count
                || (tri[2] as usize) >= vertex_count
            {
                continue;
            }
            let [a, b, c] = [tri[0], tri[1], tri[2]].map(|i| pos_of(self, i));
            let Some(height) = height(a, b, c) else {
                continue; // fully collapsed
            };
            if height < h_eps {
                if repair != Repair::ExactIndexed || exact_collinear([a, b, c]) {
                    slivers.push([tri[0], tri[1], tri[2]]);
                }
                continue; // collinear / zero-area sliver
            }
            kept.extend_from_slice(tri);
        }
        // The split below clears the tags on its own path too.
        self.forget_plane_tags_unless(kept.len() == self.indices.len() / 3 * 3);
        if repair != Repair::None && !slivers.is_empty() {
            split_across_dropped_slivers(self, &mut kept, &slivers, h_eps, repair);
        }
        self.indices = kept;
    }
}

fn exact_collinear(points: [[f64; 3]; 3]) -> bool {
    points.iter().flatten().all(|v| v.is_finite())
        && [(0, 1), (1, 2), (2, 0)].into_iter().all(|(x, y)| {
            let p = points.map(|p| [p[x], p[y]]);
            crate::math::geom2d::orientation(p[0], p[1], p[2]) == 0
        })
}

/// Canonical (sorted) form of an undirected edge.
fn canon(a: Key, b: Key) -> (Key, Key) {
    if a <= b { (a, b) } else { (b, a) }
}

/// `c`'s bits, with `-0.0` folded to `+0.0`, so a shared corner one face
/// spells `-0.0` (a negated or mirrored coordinate) still meets its
/// neighbour's `+0.0` on the long edge. Not folded for `ExactIndexed`: it can
/// only reuse a face's own apex, and folding would merge the long edges of two
/// faces into one entry that keeps the first face's apex alone.
fn key_bits(c: f32, repair: Repair) -> u32 {
    let bits = c.to_bits();
    if bits == 0x8000_0000 && repair != Repair::ExactIndexed { 0 } else { bits }
}

/// Vertex `i`'s identity across faces: the [`key_bits`] of its position.
fn key_of(mesh: &Mesh, i: u32, repair: Repair) -> Key {
    let b = i as usize * 3;
    [mesh.positions[b], mesh.positions[b + 1], mesh.positions[b + 2]].map(|c| key_bits(c, repair))
}

/// Every source vertex's [`key_of`], taken once in one pass (the split keys
/// each vertex many times). An appended apex copy is keyed directly.
struct Keys(Vec<u32>, Repair);

impl Keys {
    fn new(mesh: &Mesh, repair: Repair) -> Self {
        let whole = mesh.positions.len() / 3 * 3;
        Self(mesh.positions[..whole].iter().map(|&c| key_bits(c, repair)).collect(), repair)
    }

    fn of(&self, mesh: &Mesh, i: u32) -> Key {
        let b = i as usize * 3;
        self.0.get(b..b + 3).map_or_else(|| key_of(mesh, i, self.1), |k| [k[0], k[1], k[2]])
    }
}

/// The long edges to split, the vertex keys, and which source vertices lie on
/// some chain (an appended apex copy is past the end and counts as on one).
struct Plan<'a> {
    splits: &'a FxHashMap<(Key, Key), Vec<Apex>>,
    keys: &'a Keys,
    on_chain: &'a [bool],
}

impl Plan<'_> {
    fn on_chain(&self, i: u32) -> bool {
        self.on_chain.get(i as usize).copied().unwrap_or(true)
    }
}

pub(super) fn pos_of(mesh: &Mesh, i: u32) -> [f64; 3] {
    let b = i as usize * 3;
    [mesh.positions[b] as f64, mesh.positions[b + 1] as f64, mesh.positions[b + 2] as f64]
}

/// Height of triangle (a, b, c) over its longest edge (= 2·area / longest),
/// the measure a sliver is judged by. `None` when all three points coincide.
pub(super) fn height(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> Option<f64> {
    let longest = v3::dist(a, b).max(v3::dist(b, c)).max(v3::dist(c, a));
    if longest <= 0.0 {
        return None;
    }
    Some(v3::norm(v3::tri_normal(a, b, c)) / longest)
}

/// One dropped sliver's apex on its long edge.
#[derive(Clone, Copy)]
struct Apex {
    key: Key,
    /// Parameter along the canonical (min key → max key) long edge.
    t: f64,
    /// `(lo, hi, apex)` vertex indices of the sliver that contributed it,
    /// `lo`/`hi` in canonical edge order, so a triangle sharing the sliver's
    /// own edge indices can reuse the apex index.
    source: (u32, u32, u32),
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

/// Split the kept triangles across the long edges of the dropped `slivers`.
/// `kept` is rewritten in place; an apex copy (when normals differ) is
/// appended to `mesh`.
fn split_across_dropped_slivers(
    mesh: &mut Mesh,
    kept: &mut Vec<u32>,
    slivers: &[[u32; 3]],
    h_eps: f64,
    repair: Repair,
) {
    // 1. Each T-vertex sliver names a long edge and an apex strictly inside
    //    it. Coincident-pair needles (apex within `h_eps` of an end) are left
    //    alone: their crack is sub-grid, and a split there would make a new
    //    needle. Insertion order, never hash order, decides the output.
    let mut long_edges: Vec<LongEdge> = Vec::new();
    let mut index_of: FxHashMap<(Key, Key), usize> = FxHashMap::default();
    for tri in slivers {
        let p = tri.map(|i| pos_of(mesh, i));
        let len = [v3::dist(p[0], p[1]), v3::dist(p[1], p[2]), v3::dist(p[2], p[0])];
        let i = (0..3).fold(0, |m, e| if len[e] > len[m] { e } else { m });
        let (a, c, m) = (tri[i], tri[(i + 1) % 3], tri[(i + 2) % 3]);
        let (pa, pc, pm) = (p[i], p[(i + 1) % 3], p[(i + 2) % 3]);
        if v3::dist(pa, pm) < h_eps || v3::dist(pc, pm) < h_eps {
            continue;
        }
        let (ka, kc) = (key_of(mesh, a, repair), key_of(mesh, c, repair));
        let (lo, hi, plo, phi) = if ka <= kc { (a, c, pa, pc) } else { (c, a, pc, pa) };
        let d = [phi[0] - plo[0], phi[1] - plo[1], phi[2] - plo[2]];
        let l2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        let t = ((pm[0] - plo[0]) * d[0] + (pm[1] - plo[1]) * d[1] + (pm[2] - plo[2]) * d[2]) / l2;
        if !(t > 0.0 && t < 1.0) {
            continue;
        }
        let edge = canon(ka, kc);
        let slot = *index_of.entry(edge).or_insert_with(|| {
            long_edges.push(LongEdge { edge, apexes: Vec::new() });
            long_edges.len() - 1
        });
        let apex = Apex { key: key_of(mesh, m, repair), t, source: (lo, hi, m), valid: false };
        let list = &mut long_edges[slot].apexes;
        if !list.iter().any(|x| x.key == apex.key) {
            list.push(apex);
        }
    }
    if long_edges.is_empty() {
        return;
    }
    for le in &mut long_edges {
        le.apexes.sort_by(|x, y| x.t.total_cmp(&y.t).then(x.key.cmp(&y.key)));
    }

    // Only vertices on some chain can take part in a split; mark them once so
    // the rest of the mesh costs one key per vertex, not six per triangle.
    let keys = Keys::new(mesh, repair);
    let chain_keys: FxHashSet<Key> = long_edges.iter().flat_map(LongEdge::chain).collect();
    let on_chain: Vec<bool> =
        (0..mesh.positions.len() as u32 / 3).map(|i| chain_keys.contains(&keys.of(mesh, i))).collect();

    // 2. Only a real T-junction opens the surface: the apex is joined to its
    //    neighbour in the chain A, M1, .., Mk, C by an edge that will exist in
    //    the output — a kept triangle's edge, or the long edge of another
    //    sliver that is itself being repaired (earcut fans a run of collinear
    //    points into NESTED slivers: A-C split at M, then A-M split at M').
    //    Grown to a fixpoint; it only ever adds edges, so it terminates. An
    //    apex kept triangles merely touch elsewhere is left alone: splitting
    //    A-C there would trade one open edge for two.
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
    let splits: FxHashMap<(Key, Key), Vec<Apex>> = long_edges
        .into_iter()
        .filter_map(|le| {
            let valid: Vec<Apex> = le.apexes.into_iter().filter(|a| a.valid).collect();
            (!valid.is_empty()).then_some((le.edge, valid))
        })
        .collect();
    if splits.is_empty() {
        return;
    }

    // 3. Re-emit the kept triangles, fanning each one that sits on a split edge.
    let mut out: Vec<u32> = Vec::with_capacity(kept.len() + 6);
    let mut split = false;
    let plan = Plan { splits: &splits, keys: &keys, on_chain: &on_chain };
    for tri in kept.chunks_exact(3) {
        let tri = [tri[0], tri[1], tri[2]];
        if tri.iter().filter(|&&i| on_chain[i as usize]).count() < 2 {
            out.extend_from_slice(&tri); // no edge can lie on a long edge
            continue;
        }
        split |= emit(mesh, &plan, tri, 0, h_eps, repair, &mut out);
    }
    *kept = out;
    if split {
        // Triangle count and order changed: a stale tag would mis-bucket
        // `consolidate_coplanar` (see `Mesh::plane_tags`).
        mesh.plane_tags = None;
    }
}

/// Push `tri`, split along the first of its edges that carries apexes. Each
/// level consumes one of the triangle's original edges, so three levels cover
/// every edge; the cap is a backstop, not a limit real input reaches.
///
/// A split whose pieces would include a sub-grid sliver is refused and the
/// triangle kept whole (the T-junction stays). That happens when the
/// triangle's third vertex lies on the line of the split edge, e.g. a fan of
/// thin triangles from one far vertex onto a row of collinear points:
/// splitting there would emit exactly the zero-area triangle this pass exists
/// to remove.
fn emit(
    mesh: &mut Mesh,
    plan: &Plan,
    tri: [u32; 3],
    depth: u32,
    h_eps: f64,
    repair: Repair,
    out: &mut Vec<u32>,
) -> bool {
    if depth < 4 {
        for e in 0..3 {
            let (u, v, w) = (tri[e], tri[(e + 1) % 3], tri[(e + 2) % 3]);
            // A split edge joins two chain vertices; skip keying any other.
            if !plan.on_chain(u) || !plan.on_chain(v) {
                continue;
            }
            let (ku, kv) = (plan.keys.of(mesh, u), plan.keys.of(mesh, v));
            let Some(list) = plan.splits.get(&canon(ku, kv)) else {
                continue;
            };
            let forward = ku <= kv;
            let (lo, hi) = if forward { (u, v) } else { (v, u) };
            // Coordinate-only matches across another face may require a new
            // vertex/normal/UV. Index-only cleanup cannot make that change.
            if repair == Repair::ExactIndexed
                && list.iter().any(|a| a.source.0 != lo || a.source.1 != hi)
            {
                continue;
            }
            let ordered: Vec<Apex> =
                if forward { list.clone() } else { list.iter().rev().copied().collect() };
            let pw = pos_of(mesh, w);
            if repair == Repair::ExactIndexed && !pw.iter().all(|v| v.is_finite()) {
                continue; // invalid geometry keeps the legacy index-only path
            }
            let mut points = vec![pos_of(mesh, u)];
            points.extend(ordered.iter().map(|a| a.key.map(|c| f32::from_bits(c) as f64)));
            points.push(pos_of(mesh, v));
            if points.windows(2).any(|s| height(s[0], s[1], pw).is_none_or(|h| h < h_eps)) {
                continue;
            }
            let mut chain = vec![u];
            for apex in ordered {
                chain.push(if repair == Repair::ExactIndexed {
                    apex.source.2
                } else {
                    apex_vertex(mesh, &apex, lo, hi)
                });
            }
            chain.push(v);
            for s in chain.windows(2) {
                emit(mesh, plan, [s[0], s[1], w], depth + 1, h_eps, repair, out);
            }
            return true;
        }
    }
    out.extend_from_slice(&tri);
    false
}

/// The vertex index to use for `apex` inside a triangle whose split edge runs
/// `lo` → `hi` (canonical order). Reuses the sliver's own apex when the
/// triangle shares the sliver's edge indices (same face, same attributes) or
/// the mesh carries no normals; otherwise appends a copy at the apex's exact
/// position with the normal interpolated along the edge. A position buffer
/// that is not whole vertices takes the reuse path too: an index appended
/// after its stray floats would name a vertex straddling them.
fn apex_vertex(mesh: &mut Mesh, apex: &Apex, lo: u32, hi: u32) -> u32 {
    let has_normals = mesh.normals.len() == mesh.positions.len();
    let whole_vertices = mesh.positions.len().is_multiple_of(3);
    if !has_normals || !whole_vertices || (apex.source.0 == lo && apex.source.1 == hi) {
        return apex.source.2;
    }
    let n = |i: u32| {
        let b = i as usize * 3;
        [mesh.normals[b] as f64, mesh.normals[b + 1] as f64, mesh.normals[b + 2] as f64]
    };
    let (nl, nh) = (n(lo), n(hi));
    let mix = [0, 1, 2].map(|k| nl[k] + (nh[k] - nl[k]) * apex.t);
    let len = (mix[0] * mix[0] + mix[1] * mix[1] + mix[2] * mix[2]).sqrt();
    let normal = if len > 1e-12 { mix.map(|c| c / len) } else { nl };
    let index = (mesh.positions.len() / 3) as u32;
    // The source apex's own bits, not its key: the copy must be the
    // same f32 point to bit-keyed consumers.
    let source = apex.source.2 as usize * 3;
    mesh.positions.extend_from_within(source..source + 3);
    mesh.normals.extend(normal.map(|c| c as f32));
    index
}
