// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Small parts made of slivers alone (#14344).
//!
//! A sliver goes because the triangles beside it cover its place. A part that
//! has no other triangles, such as a 1 mm disc drawn as a fan of 256, has
//! nothing that covers it: without its slivers it is gone. Such a part stays
//! whole, unless the part itself is no wider than one sliver.

use super::edges::{Table, NONE};
use super::opened::{first_of, patches};
use super::{height, pos_of, Mesh};
use crate::math::v3;

/// The `slivers` that make up such parts. Parts are joined by edges, by
/// position. The triangles that `stay` are no slivers.
pub(super) fn sliver_parts(mesh: &Mesh, table: &Table, stay: &[bool], slivers: &[u32], h_eps: f64) -> Vec<u32> {
    let mut odd = vec![false; table.ends.len()];
    for edge in slivers.iter().flat_map(|&k| table.sides[k as usize]) {
        odd[edge as usize] ^= true;
    }
    // At an edge where these numbers differ there is another triangle too. An
    // ordinary sliver has such an edge, so most meshes end here.
    let alone = |k: u32| table.sides[k as usize].into_iter().all(|edge| odd[edge as usize] == table.odd[edge as usize]);
    if !slivers.iter().any(|&k| alone(k)) {
        return Vec::new();
    }
    let (mut patch, owner) = patches(table, slivers);
    let mut joined = vec![false; slivers.len()];
    let mut members: Vec<(usize, u32)> = Vec::with_capacity(slivers.len());
    for (i, &k) in slivers.iter().enumerate() {
        let part = first_of(&mut patch, i);
        joined[part] |= !alone(k);
        members.push((part, k));
    }
    members.sort_unstable();
    let mut parts: Vec<&[(usize, u32)]> = members
        .chunk_by(|a, b| a.0 == b.0)
        .filter(|part| part.len() > 1 && !joined[part[0].0] && is_wide(mesh, part, h_eps))
        .collect();
    if parts.is_empty() {
        return Vec::new();
    }
    for edge in table.sides.iter().zip(stay).filter(|&(_, &stays)| stays).flat_map(|(&sides, _)| sides) {
        if let Some(&k) = owner.get(edge as usize).filter(|&&k| k != NONE) {
            joined[first_of(&mut patch, k as usize)] = true;
        }
    }
    parts.retain(|part| !joined[part[0].0]);
    parts.concat().into_iter().map(|(_, k)| k).collect()
}

/// Whether the part reaches `h_eps` or more to the side of its long axis, the
/// measure a single sliver is judged by. The axis is chosen by position alone:
/// the order of the triangles and of their corners must not decide.
fn is_wide(mesh: &Mesh, part: &[(usize, u32)], h_eps: f64) -> bool {
    let points = || part.iter().flat_map(|&(_, k)| mesh.triangle(k)).map(|i| pos_of(mesh, i));
    // By x, then y, then z. Not `total_cmp`: it tells -0 from 0, the same place.
    let by_position = |a: &[f64; 3], b: &[f64; 3]| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal);
    let farthest = |from: [f64; 3]| {
        points().max_by(|a, b| v3::dist(from, *a).total_cmp(&v3::dist(from, *b)).then_with(|| by_position(a, b)))
    };
    let Some(start) = points().min_by(by_position).and_then(farthest) else { return false };
    let Some(end) = farthest(start) else { return false };
    points().any(|p| height(start, end, p).is_some_and(|h| h >= h_eps))
}
