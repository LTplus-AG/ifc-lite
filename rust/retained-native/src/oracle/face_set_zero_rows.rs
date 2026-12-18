// SPDX-License-Identifier: MPL-2.0
//! #7955 ruling 13: retained drops an authored zero-area row, which leaves its neighbours'
//! edges open by exact coordinates although nothing of the surface is lost. Such a closure
//! defect is explained only by the authored rows themselves: the set closes with all of them,
//! every row without a published triangle has no area, and the published open edges are
//! exactly what the published rows alone leave.
use super::face_sets::{AuthoredFaceSet, Edge};
use std::collections::{BTreeMap, BTreeSet};

fn counts<'a>(edges: impl Iterator<Item = &'a Edge>) -> BTreeMap<Edge, usize> {
    let mut counts: BTreeMap<Edge, usize> = BTreeMap::new();
    for edge in edges { *counts.entry(*edge).or_default() += 1; }
    counts
}
fn open_of<'a>(edges: impl Iterator<Item = &'a Edge>) -> BTreeSet<Edge> {
    counts(edges).into_iter().filter(|(_, n)| *n != 2).map(|(edge, _)| edge).collect()
}
/// How often each mesh edge is used, by exact coordinates; +0 and -0 are the same corner.
/// A ragged index list or a non-finite corner is no mesh: NaN corners would otherwise pair
/// by their bits and read as closed.
pub(super) fn mesh_edge_counts(positions: &[f64], indices: &[u32]) -> Option<BTreeMap<Edge, usize>> {
    if !indices.len().is_multiple_of(3) { return None; }
    let key = |i: u32| -> Option<[u64; 3]> {
        let at = (i as usize).checked_mul(3)?;
        let p = positions.get(at..at + 3)?;
        p.iter().all(|v| v.is_finite()).then(|| [(p[0] + 0.).to_bits(), (p[1] + 0.).to_bits(), (p[2] + 0.).to_bits()])
    };
    let mut edges = Vec::with_capacity(indices.len());
    for triangle in indices.chunks_exact(3) {
        for (a, b) in [(0, 1), (1, 2), (2, 0)] {
            let (a, b) = (key(triangle[a])?, key(triangle[b])?);
            edges.push((a.min(b), a.max(b)));
        }
    }
    Some(counts(edges.iter()))
}
/// The mesh's open edges by exact coordinates: every edge not used exactly twice.
pub fn mesh_open_edges(positions: &[f64], indices: &[u32]) -> Option<BTreeSet<Edge>> {
    Some(mesh_edge_counts(positions, indices)?.into_iter().filter(|(_, n)| *n != 2).map(|(edge, _)| edge).collect())
}
/// How many of a part's open edges the set's dropped zero-area rows explain: all of them or
/// `None`. `keys` names each published triangle's row; `positions` are the part's own, which
/// a faithful copy keeps bit-identical to the authored points.
pub fn explained_open_edges(set: &AuthoredFaceSet, positions: &[f64], indices: &[u32], keys: &[Option<u32>]) -> Option<usize> {
    let open = mesh_open_edges(positions, indices)?;
    if open.is_empty() { return Some(0); }
    if set.open_edges != 0 || keys.len() != indices.len() / 3 { return None; }
    // A key past the authored rows names no row: it cannot be skipped, only refused.
    let published: BTreeSet<usize> = keys.iter().map(|k| k.map(|k| k as usize).filter(|k| *k < set.rows.len())).collect::<Option<_>>()?;
    let dropped_have_no_area = set.rows.iter().enumerate()
        .all(|(k, row)| published.contains(&k) || row.area_m2 == Some(0.));
    let left = open_of(published.iter().map(|k| set.row_edges.get(*k)).collect::<Option<Vec<_>>>()?.into_iter().flatten());
    (dropped_have_no_area && open == left).then_some(open.len())
}
