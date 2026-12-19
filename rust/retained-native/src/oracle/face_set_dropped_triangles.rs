// SPDX-License-Identifier: MPL-2.0
//! #7955 ruling 20 (rvt01's doors): a near-degenerate triangle retained drops from its own
//! triangulation of a closed polygon row leaves exactly that triangle's three edges open.
use super::face_set_zero_rows::{mesh_corner, mesh_edge_counts, over_row_limits};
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
    if remaining.len() != set.rows.len() { return None; }
    let expected = remaining.iter().try_fold(0usize, |n, &count| n.checked_add(count))?;
    let deficit = expected.checked_sub(indices.len() / 3)?;
    if open.len().div_ceil(3) > deficit { return None; }
    if let Some(keys) = keys {
        check_row_deficits(set, positions, indices, keys, &mut remaining)?;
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
    let mut budget = deficit;
    cycles(&open, |corners, needed| {
        budget = budget.checked_sub(needed)?;
        let row = on.get(corners.first()?)?.iter().copied()
            .find(|&k| remaining[k] >= needed && corners.is_subset(&rows[k]))?;
        remaining[row] -= needed;
        Some(())
    })?;
    Some(open.len())
}

// Cancel each row's published edges against its own authored boundary.
// Internal diagonals occur twice. What remains must be explainable by the
// missing triangles of this row, even when another row has spare capacity.
fn check_row_deficits(
    set: &AuthoredFaceSet, positions: &[f64], indices: &[u32], keys: &[Option<u32>], remaining: &mut [usize],
) -> Option<()> {
    if keys.len() != indices.len() / 3 || set.row_edges.len() != remaining.len() { return None; }
    let mut boundaries: Vec<BTreeSet<Edge>> = set.row_edges.iter().map(|row| row.iter().copied().collect()).collect();
    for (triangle, &key) in indices.chunks_exact(3).zip(keys) {
        let row = key? as usize;
        let left = remaining.get_mut(row)?;
        *left = left.checked_sub(1)?;
        let boundary = &mut boundaries[row];
        let corner = |i| mesh_corner(positions, i);
        let (a, b, c) = (corner(triangle[0])?, corner(triangle[1])?, corner(triangle[2])?);
        for (x, y) in [(a, b), (b, c), (c, a)] {
            let edge = (x.min(y), x.max(y));
            if !boundary.remove(&edge) { boundary.insert(edge); }
        }
    }
    for (boundary, mut budget) in boundaries.iter().zip(remaining.iter().copied()) {
        cycles(boundary, |_, needed| {
            budget = budget.checked_sub(needed)?;
            Some(())
        })?;
    }
    Some(())
}

type Corner = [u64; 3];

// One simple n-edge hole costs n-2 triangles. For cycles sharing vertices,
// E-V+1 bounds their number, and every missing triangle exposes at most
// three edges. Charge each connected component once.
fn cycles(edges: &BTreeSet<Edge>, mut charge: impl FnMut(&BTreeSet<Corner>, usize) -> Option<()>) -> Option<()> {
    let mut next: BTreeMap<Corner, Vec<Corner>> = BTreeMap::new();
    for &(a, b) in edges { next.entry(a).or_default().push(b); next.entry(b).or_default().push(a); }
    let mut seen = BTreeSet::new();
    for &start in next.keys() {
        if !seen.insert(start) { continue; }
        let (mut corners, mut stack) = (BTreeSet::from([start]), vec![start]);
        let mut count = 0;
        while let Some(p) = stack.pop() {
            let neighbors = &next[&p];
            if !neighbors.len().is_multiple_of(2) { return None; }
            count += neighbors.len() / 2;
            for &q in neighbors { if seen.insert(q) { corners.insert(q); stack.push(q); } }
        }
        let max_cycles = count + 1 - corners.len();
        charge(&corners, count.saturating_sub(2 * max_cycles).max(count.div_ceil(3)))?;
    }
    Some(())
}
