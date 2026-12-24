// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Small parts made of slivers alone (#14344).
//!
//! A sliver goes because the triangles beside it cover its place. A part that
//! has no other triangles, such as a 1 mm disc drawn as a fan of 256, has
//! nothing that covers it: without its slivers it is gone. Such a part stays
//! whole, unless the part itself is no wider than one sliver.

use super::plan::{canon, key_of, Key};
use super::{height, pos_of, Mesh};
use crate::math::v3;
use rustc_hash::{FxHashMap, FxHashSet};

/// Which of the `slivers` make up such a part. Parts are joined by edges, by
/// position. `kept` holds the triangles that are no slivers.
pub(super) fn sliver_parts(mesh: &Mesh, kept: &[u32], slivers: &[[u32; 3]], h_eps: f64) -> Vec<usize> {
    let mut part: Vec<usize> = (0..slivers.len()).collect();
    let mut owner: FxHashMap<(Key, Key), usize> = FxHashMap::default();
    for (k, &tri) in slivers.iter().enumerate() {
        for edge in edges(mesh, tri) {
            let other = *owner.entry(edge).or_insert(k);
            let (a, b) = (root(&mut part, other), root(&mut part, k));
            part[a.max(b)] = a.min(b);
        }
    }
    let mut by_part: Vec<(usize, usize)> = (0..slivers.len()).map(|k| (root(&mut part, k), k)).collect();
    by_part.sort_unstable();
    // Ordinary slivers stand alone or in a thin row, so most meshes end here
    // and their other triangles are never looked at.
    let mut stays: FxHashSet<usize> = by_part
        .chunk_by(|a, b| a.0 == b.0)
        .filter(|members| members.len() > 1 && is_wide(mesh, slivers, members, h_eps))
        .map(|members| members[0].0)
        .collect();
    for tri in kept.chunks_exact(3) {
        if stays.is_empty() {
            return Vec::new();
        }
        for edge in edges(mesh, [tri[0], tri[1], tri[2]]) {
            if let Some(&k) = owner.get(&edge) {
                stays.remove(&root(&mut part, k));
            }
        }
    }
    by_part.into_iter().filter(|(root, _)| stays.contains(root)).map(|(_, k)| k).collect()
}

fn edges(mesh: &Mesh, tri: [u32; 3]) -> [(Key, Key); 3] {
    let [a, b, c] = tri.map(|i| key_of(mesh, i, true));
    [canon(a, b), canon(b, c), canon(c, a)]
}

fn root(part: &mut [usize], mut k: usize) -> usize {
    while part[k] != k {
        part[k] = part[part[k]];
        k = part[k];
    }
    k
}

/// Whether the part reaches `h_eps` or more to the side of its long axis, the
/// measure a single sliver is judged by. The axis is chosen by position alone:
/// the order of the triangles and of their corners must not decide.
fn is_wide(mesh: &Mesh, slivers: &[[u32; 3]], members: &[(usize, usize)], h_eps: f64) -> bool {
    let points = || members.iter().flat_map(|&(_, k)| slivers[k]).map(|i| pos_of(mesh, i));
    // By x, then y, then z. Not `total_cmp`: it tells -0 from 0, the same place.
    let by_position = |a: &[f64; 3], b: &[f64; 3]| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal);
    let farthest = |from: [f64; 3]| {
        points().max_by(|a, b| v3::dist(from, *a).total_cmp(&v3::dist(from, *b)).then_with(|| by_position(a, b)))
    };
    let Some(start) = points().min_by(by_position).and_then(farthest) else { return false };
    let Some(end) = farthest(start) else { return false };
    points().any(|p| height(start, end, p).is_some_and(|h| h >= h_eps))
}
