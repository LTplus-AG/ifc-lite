// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{cross, dot, sub, vertex_key, world, Edge, Face, Vec3};
use std::collections::{HashMap, HashSet};

pub(super) fn between([a, b]: Edge, mid: [u32; 3]) -> bool {
    // A source vertex is only known to its f32 rounding interval. Intersect
    // the possible segment parameters across axes, so a coarse X coordinate
    // never relaxes the test along a precisely represented Y or Z axis.
    if mid == a || mid == b {
        return false;
    }
    let bounds = |bits| {
        let x = f32::from_bits(bits);
        let centre = f64::from(x);
        ((centre + f64::from(x.next_down())) * 0.5, (centre + f64::from(x.next_up())) * 0.5)
    };
    let (mut start, mut end) = (0.0_f64, 1.0_f64);
    for i in 0..3 {
        if a[i] == b[i] {
            if mid[i] != a[i] {
                return false;
            }
            continue;
        }
        let (mut lo, mut hi) = (bounds(a[i]), bounds(b[i]));
        let mut m = bounds(mid[i]);
        if lo.0 > hi.0 {
            lo = (-lo.1, -lo.0);
            hi = (-hi.1, -hi.0);
            m = (-m.1, -m.0);
        }
        start = start.max((m.0 - lo.1) / (hi.1 - lo.1));
        end = end.min((m.1 - lo.0) / (hi.0 - lo.0));
    }
    start <= end && start < 1. && end > 0.
}

// Walk hash collections in numeric coordinate order. The straightness test
// is not transitive, so hash order would pick between valid outcomes, and raw
// f32 bits order negative coordinates backwards, so the pick would change
// when the model is translated (#14048 S5C5).
pub(super) fn sorted<'k, T: Numeric + 'k>(items: impl IntoIterator<Item = &'k T>) -> Vec<T> {
    let mut items: Vec<T> = items.into_iter().copied().collect();
    items.sort_unstable_by_key(|&item| item.numeric());
    items
}

pub(super) trait Numeric: Copy {
    type Key: Ord;
    fn numeric(self) -> Self::Key;
}

// The same total order as `f32::total_cmp`, on the key's stored bits.
fn total_order(bits: u32) -> i32 {
    let key = bits as i32;
    key ^ (((key >> 31) as u32) >> 1) as i32
}

impl Numeric for [u32; 3] {
    type Key = [i32; 3];
    fn numeric(self) -> Self::Key {
        self.map(total_order)
    }
}

impl<const N: usize> Numeric for [[u32; 3]; N] {
    type Key = [[i32; 3]; N];
    fn numeric(self) -> Self::Key {
        self.map(|vertex| vertex.map(total_order))
    }
}

fn rounded(key: [u32; 3]) -> Vec3 {
    key.map(|bits| f64::from(f32::from_bits(bits)))
}

// A sliver can flatten at source precision even with three distinct keys.
pub(super) fn collapsed(keys: super::TriangleKey) -> bool {
    let [a, b, c] = keys.map(rounded);
    cross(sub(b, a), sub(c, a)) == [0.; 3]
}

fn on_segment(a: Vec3, b: Vec3, mid: Vec3) -> bool {
    let direction = sub(b, a);
    let delta = sub(mid, a);
    let along = dot(delta, direction);
    let length2 = dot(direction, direction);
    let offset = cross(delta, direction);
    along > 0. && along < length2 && dot(offset, offset) <= 1e-18 * length2
}

// Remove straight subdivisions before splitting the receiver boundary at
// source vertices. Never join separate loops through a shared vertex.
pub(super) fn simplify(boundary: &mut HashSet<Edge>, face: &Face) -> Option<()> {
    // Test collinearity in face space. At large world offsets even an exact
    // midpoint can round off its segment. A shared rounded key can still
    // match directly, but cannot establish a unique UV for simplification.
    let mut local = HashMap::new();
    for triangle in face.triangles.chunks_exact(6) {
        let keys = [0, 2, 4].map(|i| vertex_key(world(face, triangle[i], triangle[i + 1])));
        // Collapsed triangles contribute no edges to the rounded boundary.
        if collapsed(keys) {
            continue;
        }
        for (key, uv) in keys.into_iter().zip(triangle.chunks_exact(2)) {
            let point = [uv[0], uv[1], 0.];
            let entry = local.entry(key).or_insert(Some(point));
            if *entry != Some(point) {
                *entry = None;
            }
        }
    }
    let straight = |a, b, mid| {
        // Removing a flattened sliver exposes its two shorter edges.
        // These are straight in source space even if the UVs bend.
        if collapsed([a, b, mid]) && on_segment(rounded(a), rounded(b), rounded(mid)) {
            return true;
        }
        match (local[&a], local[&b], local[&mid]) {
            (Some(p), Some(q), Some(r)) => on_segment(p, q, r),
            _ => false,
        }
    };
    // A receiver T-junction leaves a closed, zero-area chain after exact
    // cancellation. Remove only complete reverse chains in unrounded UVs.
    let mut neighbours = HashMap::new();
    for &[a, b] in boundary.iter() {
        neighbours.entry(a).or_insert_with(Vec::new).push(b);
    }
    let mut budget = boundary.len().saturating_mul(8);
    for [a, b] in sorted(boundary.iter()) {
        if !boundary.contains(&[a, b]) { continue; }
        let chain = reverse_chain([a, b], &neighbours, &mut budget, |[from, to], mid| {
            straight(from, to, mid)
        })?;
        if !chain.is_empty() {
            boundary.remove(&[a, b]);
            for [x, y] in chain {
                if !boundary.remove(&[y, x]) { return None; }
            }
        }
    }
    let mut incoming = HashMap::new();
    let mut outgoing = HashMap::new();
    for &[a, b] in boundary.iter() {
        incoming
            .entry(b)
            .and_modify(|v| *v = None)
            .or_insert(Some(a));
        outgoing
            .entry(a)
            .and_modify(|v| *v = None)
            .or_insert(Some(b));
    }
    for mid in sorted(outgoing.keys()) {
        let (Some(a), Some(b)) = (*incoming.get(&mid)?, *outgoing.get(&mid)?) else {
            continue;
        };
        if straight(a, b, mid) {
            if !boundary.insert([a, b]) {
                return None;
            }
            boundary.remove(&[a, mid]);
            boundary.remove(&[mid, b]);
            if outgoing[&a].is_some() {
                outgoing.insert(a, Some(b));
            }
            if incoming[&b].is_some() {
                incoming.insert(b, Some(a));
            }
        }
    }
    Some(())
}

// A long interior edge can be opposed by a chain of shorter edges. Split
// only when the entire reverse chain is present and unambiguous.
pub(super) fn interior_splits(
    owners: &mut HashMap<Edge, Option<super::TriangleKey>>,
    outgoing: &HashMap<[u32; 3], Vec<[u32; 3]>>,
    budget: &mut usize,
) -> Option<HashMap<Edge, Vec<Edge>>> {
    let mut splits = HashMap::new();
    for [a, b] in sorted(owners.keys()) {
        if owners.contains_key(&[b, a]) { continue; }
        let segments = reverse_chain([a, b], outgoing, budget, between)?;
        if !segments.is_empty() { splits.insert([a, b], segments); }
    }
    for (edge, segments) in &splits {
        let owner = owners.remove(edge)?;
        for &segment in segments {
            if owners.insert(segment, owner).is_some() { return None; }
        }
    }
    Some(splits)
}

fn reverse_chain(
    [a, b]: Edge,
    outgoing: &HashMap<[u32; 3], Vec<[u32; 3]>>,
    budget: &mut usize,
    inside: impl Fn(Edge, [u32; 3]) -> bool,
) -> Option<Vec<Edge>> {
    let mut end = b;
    let mut segments = Vec::new();
    while let Some(next) = outgoing.get(&end) {
        *budget = budget.checked_sub(next.len())?;
        let mut steps = next
            .iter()
            .copied()
            .filter(|&v| v == a || inside([end, a], v));
        let Some(mid) = steps.next() else { break };
        if steps.next().is_some() {
            break;
        }
        segments.push([mid, end]);
        if mid == a {
            return Some(segments);
        }
        end = mid;
    }
    Some(Vec::new())
}
