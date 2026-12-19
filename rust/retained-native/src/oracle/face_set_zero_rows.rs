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
pub(super) fn mesh_corner(positions: &[f64], i: u32) -> Option<[u64; 3]> {
    let at = (i as usize).checked_mul(3)?;
    let p = positions.get(at..at.checked_add(3)?)?;
    p.iter().all(|v| v.is_finite()).then(|| [p[0], p[1], p[2]].map(|x| (x + 0.).to_bits()))
}

/// How often each mesh edge is used in each direction (`[low -> high, high -> low]`), by exact
/// coordinates; +0 and -0 are the same corner. An empty triangle stream, a ragged index list
/// or a non-finite corner is no mesh: NaN corners would otherwise pair by their bits and read
/// as closed, and nothing at all would read as a closed shell.
pub(super) fn mesh_edge_counts(positions: &[f64], indices: &[u32]) -> Option<BTreeMap<Edge, [usize; 2]>> {
    if indices.is_empty() || !indices.len().is_multiple_of(3) { return None; }
    let key = |i| mesh_corner(positions, i);
    let mut counts: BTreeMap<Edge, [usize; 2]> = BTreeMap::new();
    for triangle in indices.chunks_exact(3) {
        for (a, b) in [(0, 1), (1, 2), (2, 0)] {
            let (a, b) = (key(triangle[a])?, key(triangle[b])?);
            counts.entry((a.min(b), a.max(b))).or_default()[usize::from(a > b)] += 1;
        }
    }
    Some(counts)
}
/// The mesh's open edges by exact coordinates: every edge not run exactly once each way. An
/// edge used twice in one direction joins two triangles wound against each other.
pub fn mesh_open_edges(positions: &[f64], indices: &[u32]) -> Option<BTreeSet<Edge>> {
    Some(mesh_edge_counts(positions, indices)?.into_iter().filter(|(_, n)| *n != [1, 1]).map(|(edge, _)| edge).collect())
}
/// How many of a part's open edges the set's dropped zero-area rows explain: all of them or
/// `None`. `keys` names each published triangle's row; `positions` are the part's own, which
/// a faithful copy keeps bit-identical to the authored points.
pub fn explained_open_edges(set: &AuthoredFaceSet, positions: &[f64], indices: &[u32], keys: &[Option<u32>]) -> Option<usize> {
    // One key per triangle, each naming an authored row: a key past the rows is refused, never
    // skipped, and a closed mesh is held to it too.
    if keys.len() != indices.len() / 3 { return None; }
    let published: BTreeSet<usize> = keys.iter().map(|k| k.map(|k| k as usize).filter(|k| *k < set.rows.len())).collect::<Option<_>>()?;
    let counts = mesh_edge_counts(positions, indices)?;
    let open: BTreeSet<Edge> = counts.iter().filter(|(_, n)| **n != [1, 1]).map(|(edge, _)| *edge).collect();
    if open.is_empty() { return Some(0); }
    if set.open_edges != 0 { return None; }
    // A dropped row only takes partners away: no edge may be used more than the published rows'
    // own triangulations allow. Extra copies of a row's triangles are a defect nothing explains.
    if over_row_limits(set, &counts, |k| published.contains(&k)) { return None; }
    let dropped_have_no_area = set.rows.iter().enumerate()
        .all(|(k, row)| published.contains(&k) || row.area_m2 == Some(0.));
    let left = open_of(published.iter().map(|k| set.row_edges.get(*k)).collect::<Option<Vec<_>>>()?.into_iter().flatten());
    (dropped_have_no_area && open == left).then_some(open.len())
}
/// Whether some mesh edge is used more often, or more often one way, than any triangulation of
/// the chosen authored rows (without new corners, all wound with the rows or all against them)
/// allows. Per row: an outer-ring adjacency once, the ring's way; a hole adjacency once, either
/// way; two of the row's corners that are not adjacent once each way, as a diagonal. An edge
/// from a corner to itself, or between corners sharing no chosen row, allows nothing.
pub(super) fn over_row_limits(set: &AuthoredFaceSet, counts: &BTreeMap<Edge, [usize; 2]>, chosen: impl Fn(usize) -> bool) -> bool {
    let bits = |p: &[f64; 3]| p.map(|v| (v + 0.).to_bits());
    // Per edge and row: [outer low -> high, outer high -> low, hole either way].
    let (mut on, mut ring_uses) = (BTreeMap::<[u64; 3], BTreeSet<usize>>::new(), BTreeMap::<(Edge, usize), [usize; 3]>::new());
    for (k, (row, ends)) in set.rows.iter().zip(&set.row_rings).enumerate().filter(|(k, _)| chosen(*k)) {
        for p in &row.points { on.entry(bits(p)).or_default().insert(k); }
        let mut start = 0;
        for (r, &end) in ends.iter().enumerate() {
            let ring: Vec<[u64; 3]> = row.points.get(start..end).unwrap_or_default().iter().map(bits).collect();
            for (i, a) in ring.iter().enumerate() {
                let b = ring[(i + 1) % ring.len()];
                if *a == b { continue; }
                let slot = if r > 0 { 2 } else { usize::from(*a > b) };
                ring_uses.entry(((*a.min(&b), *a.max(&b)), k)).or_default()[slot] += 1;
            }
            start = end;
        }
    }
    let limits: Vec<([usize; 2], [usize; 3])> = counts.iter().map(|(&(a, b), n)| {
        let mut limit = [0; 3];
        if let (true, Some((x, y))) = (a != b, on.get(&a).zip(on.get(&b))) {
            for k in x.intersection(y) {
                let uses = ring_uses.get(&((a, b), *k)).copied().unwrap_or([1, 1, 0]);
                for (l, u) in limit.iter_mut().zip(uses) { *l += u; }
            }
        }
        (*n, limit)
    }).collect();
    let fits = |flip: usize| limits.iter().all(|(n, l)| n[0].saturating_sub(l[flip]) + n[1].saturating_sub(l[1 - flip]) <= l[2]);
    !fits(0) && !fits(1)
}
