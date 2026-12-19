// SPDX-License-Identifier: MPL-2.0
//! #7955 ruling 20 (rvt01's doors): a near-degenerate triangle retained drops from its own
//! triangulation of a closed polygon row leaves exactly that triangle's three edges open.
use super::face_set_zero_rows::{mesh_edge_counts, over_row_limits};
use super::face_sets::{AuthoredFaceSet, Edge};
use std::collections::{BTreeMap, BTreeSet};

/// Inside a closed polygon row, retained may drop near-degenerate triangles of its own
/// triangulation; adjacent ones along collinear corners leave one thin cycle (rvt01 #22375: four
/// corners on a line). Each component of the published open edges must then be such a cycle,
/// every corner meeting an even number of them, all on one authored row. That the dropped
/// triangles have no real area is not decided here: the row-area gate decides it, and the
/// caller requires it.
pub fn dropped_triangle_edges(set: &AuthoredFaceSet, positions: &[f64], indices: &[u32]) -> Option<usize> {
    explain(set, positions, indices, None)
}

/// The comparison has a source row for each published triangle. A deficit on one
/// row cannot buy an extra triangle on another, even below the area tolerance.
pub fn dropped_triangle_edges_by_row(
    set: &AuthoredFaceSet, positions: &[f64], indices: &[u32], keys: &[Option<u32>],
) -> Option<usize> {
    explain(set, positions, indices, Some(keys))
}

fn explain(
    set: &AuthoredFaceSet, positions: &[f64], indices: &[u32], keys: Option<&[Option<u32>]>,
) -> Option<usize> {
    let counts = mesh_edge_counts(positions, indices)?;
    // Two adjacent rows may share a diagonal. After pairing opposite uses,
    // a dropped triangle leaves one unmatched use, never a same-way pair.
    if counts.values().any(|n| *n != [1, 1] && n[0].abs_diff(n[1]) != 1) { return None; }
    let open: BTreeSet<Edge> = counts.iter().filter(|(_, n)| **n != [1, 1]).map(|(edge, _)| *edge).collect();
    if open.is_empty() || set.open_edges != 0 { return None; }
    // A triangulation with n boundary vertices and h holes has n + 2h - 2 triangles.
    let mut remaining = set.rows.iter().zip(&set.row_rings).map(|(row, rings)| {
        let holes = rings.len().checked_sub(1)?;
        row.points.len().checked_add(holes.checked_mul(2)?)?.checked_sub(2)
    }).collect::<Option<Vec<_>>>()?;
    if remaining.len() != set.rows.len() || indices.len() / 3 >= remaining.iter().sum::<usize>() {
        return None;
    }
    if let Some(keys) = keys {
        if keys.len() != indices.len() / 3 { return None; }
        for &key in keys {
            let left = remaining.get_mut(key? as usize)?;
            *left = left.checked_sub(1)?;
        }
    }
    let bits = |p: &[f64; 3]| p.map(|v| (v + 0.).to_bits());
    let rows: Vec<BTreeSet<[u64; 3]>> = set.rows.iter().map(|row| row.points.iter().map(bits).collect()).collect();
    // The rows each corner lies on: a component can only be inside a row its first corner is on.
    let mut on: BTreeMap<[u64; 3], Vec<usize>> = BTreeMap::new();
    for (k, row) in rows.iter().enumerate() { for &corner in row { on.entry(corner).or_default().push(k); } }
    // Dropping triangles only lowers how often an edge is used: no edge may be used more, or more
    // one way, than a triangulation of the rows allows. A sliver published twice over an internal
    // diagonal, a triangle with a repeated corner, or a row wound against the rest is not a drop.
    if over_row_limits(set, &counts, |_| true) { return None; }
    let mut degree: BTreeMap<[u64; 3], usize> = BTreeMap::new();
    for (a, b) in &open { *degree.entry(*a).or_default() += 1; *degree.entry(*b).or_default() += 1; }
    if degree.values().any(|d| d % 2 != 0) { return None; }
    // Each connected component of open edges, by one walk over corner adjacency.
    let mut next: BTreeMap<[u64; 3], Vec<[u64; 3]>> = BTreeMap::new();
    for &(a, b) in &open { next.entry(a).or_default().push(b); next.entry(b).or_default().push(a); }
    let mut seen: BTreeSet<[u64; 3]> = BTreeSet::new();
    for &start in next.keys() {
        if !seen.insert(start) { continue; }
        let (mut corners, mut stack) = (BTreeSet::from([start]), vec![start]);
        while let Some(p) = stack.pop() {
            for &q in &next[&p] { if seen.insert(q) { corners.insert(q); stack.push(q); } }
        }
        if !on.get(&start).is_some_and(|ks| ks.iter().any(|&k| remaining[k] > 0 && corners.is_subset(&rows[k]))) { return None; }
    }
    Some(open.len())
}
