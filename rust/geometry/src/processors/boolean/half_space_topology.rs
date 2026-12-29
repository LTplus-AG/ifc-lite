// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Separate free rims from the host at an own-face cut (#15161). Work on
//! geometric edges only. The triangles sent to the clipper never change.

use crate::mesh_check::{bits_zero_folded, Key3};
use crate::UnionFind;
use rustc_hash::FxHashMap;

type Edge = (Key3, Key3);

/// The six f32 patterns of an edge in three words, for a cheaper hash.
pub(super) type Packed = (u64, u64, u64);

/// Shared map representation across component discovery, seam peeling, and ledge checks.
pub(super) type EdgeMap = FxHashMap<Packed, [u32; 3]>;

const SPLIT_BIT: u32 = 1 << 31;

fn pack((a, b): Edge) -> Packed {
    let two = |lo: i64, hi: i64| (hi as u64) << 32 | lo as u64;
    (two(a[0], a[1]), two(a[2], b[0]), two(b[1], b[2]))
}

pub(super) fn pack_ordered(a: Key3, b: Key3) -> Packed {
    pack(ordered((a, b)))
}

fn unpack((x, y, z): Packed) -> Edge {
    let (lo, hi) = (|w: u64| i64::from(w as u32), |w: u64| (w >> 32) as i64);
    ([lo(x), hi(x), lo(y)], [hi(y), lo(z), hi(z)])
}

fn ordered((a, b): Edge) -> Edge {
    (a.min(b), a.max(b))
}

fn point(key: Key3) -> [f64; 3] {
    key.map(|bits| f64::from(f32::from_bits(bits as u32)))
}

#[path = "half_space_lines.rs"]
mod lines;
use lines::f32_sort_key;

// Peeling can expose a seam whose long and short edges all started
// with two uses. Split every multi-edge line at all of its endpoints.
#[cold]
#[inline(never)]
fn subdivisions(uses: &EdgeMap) -> Option<Vec<(Packed, Vec<Packed>)>> {
    let edges: Vec<Packed> = uses.keys().copied().collect();
    let mut splits = Vec::new();
    // Adversarial overlapping intervals can have quadratic incidence.
    // Reject this component before peeling if expansion is excessive.
    let mut budget = (uses.len() as u64).saturating_mul(16);
    for (axis, group) in lines::group(&edges) {
        if group.len() < 2 {
            continue;
        }
        let mut raw = Vec::with_capacity(group.len() * 2);
        let mut order = Vec::with_capacity(group.len() * 2);
        for &idx in &group {
            let (a, b) = unpack(edges[idx as usize]);
            for p in [a, b] {
                let key = f32_sort_key(p[axis] as u32);
                order.push((u64::from(key) << 32) | raw.len() as u64);
                raw.push(p);
            }
        }
        order.sort_unstable();
        let mut coords = Vec::with_capacity(order.len());
        let mut knots = Vec::with_capacity(order.len());
        for entry in order {
            let coord = (entry >> 32) as u32;
            if coords.last() != Some(&coord) {
                coords.push(coord);
                knots.push(raw[entry as u32 as usize]);
            }
        }
        for idx in group {
            let packed = edges[idx as usize];
            let (a, b) = unpack(packed);
            let i = coords
                .binary_search(&f32_sort_key(a[axis] as u32))
                .expect("edge endpoint");
            let j = coords
                .binary_search(&f32_sort_key(b[axis] as u32))
                .expect("edge endpoint");
            let span = i.abs_diff(j);
            if span > 1 {
                budget =
                    budget.checked_sub((span as u64).checked_mul(u64::from(uses[&packed][0]))?)?;
                let pieces = knots[i.min(j)..=i.max(j)]
                    .windows(2)
                    .map(|pair| pack(ordered((pair[0], pair[1]))))
                    .collect();
                splits.push((packed, pieces));
            }
        }
    }
    Some(splits)
}

#[inline]
fn face_edges(points: &[[f32; 3]], face: &[u32; 3]) -> Option<[Edge; 3]> {
    let [a, b, c] = face.map(|i| bits_zero_folded(points[i as usize]));
    (a != b && b != c && c != a).then_some([(a, b), (b, c), (c, a)])
}

/// The faces of a closed mesh, also of one closed through subdivided seams,
/// have directed areas that add up to exactly zero. A sum along the plane's
/// normal past its own rounding proves an opening without an edge ledger.
#[inline(never)]
pub(super) fn leaves_an_opening(mesh: &crate::Mesh, plane: &crate::csg::Plane) -> bool {
    let points = mesh.positions.as_chunks::<3>().0;
    let n = plane.normal;
    let (mut sum, mut size) = (0.0f64, 0.0f64);
    for face in mesh.indices.as_chunks::<3>().0 {
        let [a, b, c] = face.map(|i| points[i as usize].map(f64::from));
        let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        for (i, j, k) in [(0, 1, 2), (1, 2, 0), (2, 0, 1)] {
            let (p, q) = (u[j] * v[k], u[k] * v[j]);
            sum += (p - q) * n[i];
            size += (p.abs() + q.abs()) * n[i].abs();
        }
    }
    // Each term is rounded a fixed number of times, and the running sum once
    // per term. Not a number is no proof.
    let steps = (mesh.indices.len() + 16) as f64;
    sum.abs() > steps * f64::EPSILON * size
}

/// A thin covered host can be closed through subdivisions even when
/// the ordinary directed ledger has unmatched whole edges.
#[cold]
#[inline(never)]
pub(super) fn balanced_seams(ledger: &crate::mesh_check::EdgeLedger) -> bool {
    // The change in signed coverage at every knot must be zero. Starting
    // outside the first interval at zero, this proves zero on every span.
    let mut packed = Vec::new();
    let mut counts = Vec::new();
    for (a, b, count) in ledger.unbalanced() {
        packed.push(pack((a, b)));
        counts.push(count);
    }
    for (axis, group) in lines::group(&packed) {
        if group.len() < 2 {
            return false;
        }
        let mut deltas = Vec::with_capacity(group.len() * 2);
        let mut events = Vec::with_capacity(group.len() * 2);
        for idx in group {
            let (a, b) = unpack(packed[idx as usize]);
            let count = counts[idx as usize];
            events.push((u64::from(a[axis] as u32) << 32) | deltas.len() as u64);
            deltas.push(count);
            events.push((u64::from(b[axis] as u32) << 32) | deltas.len() as u64);
            deltas.push(-count);
        }
        events.sort_unstable();
        let mut prev = events[0] >> 32;
        let mut net = 0i64;
        for event in events {
            let key = event >> 32;
            if key != prev {
                if net != 0 {
                    return false;
                }
                prev = key;
                net = 0;
            }
            net += deltas[event as u32 as usize];
        }
        if net != 0 {
            return false;
        }
    }
    true
}

/// Match long edges against shorter neighbours before we charge the
/// subdivision budget. An interval sweep needs one entry per distinct
/// edge even when the number of overlapping pairs would be quadratic.
/// Touching only at an endpoint never joins two components.
#[cold]
#[inline(never)]
fn join_overlaps(sets: &mut UnionFind, edges: EdgeMap) {
    let mut packed = Vec::with_capacity(edges.len());
    let mut owners = Vec::with_capacity(edges.len());
    for (edge, slot) in edges {
        packed.push(edge);
        owners.push(slot[0]);
    }
    // Only set membership escapes the sweep. Assign output slots in face order.
    for (axis, group) in lines::group(&packed) {
        if group.len() < 2 {
            continue;
        }
        let mut spans = Vec::with_capacity(group.len());
        let mut order = Vec::with_capacity(group.len());
        for (k, idx) in group.into_iter().enumerate() {
            let (a, b) = unpack(packed[idx as usize]);
            let (ka, kb) = (f32_sort_key(a[axis] as u32), f32_sort_key(b[axis] as u32));
            let (lo, hi) = (ka.min(kb), ka.max(kb));
            spans.push((hi, owners[idx as usize]));
            order.push((u64::from(lo) << 32) | k as u64);
        }
        order.sort_unstable();
        let (mut end, mut active) = spans[order[0] as u32 as usize];
        for &entry in &order[1..] {
            let lo = (entry >> 32) as u32;
            let (hi, owner) = spans[entry as u32 as usize];
            if lo < end {
                sets.union(active, owner);
            }
            if hi > end {
                end = hi;
                active = owner;
            }
        }
    }
}

/// Charge each edge-connected component separately, including seams
/// whose two sides have different subdivisions.
#[inline(never)]
pub(super) fn components(points: &[[f32; 3]], faces: &[[u32; 3]]) -> Vec<Vec<[u32; 3]>> {
    let mut sets = UnionFind::new(faces.len());
    let mut first: EdgeMap =
        FxHashMap::with_capacity_and_hasher(faces.len() * 3 / 2, Default::default());
    let mut count = faces.len();
    for (i, face) in faces.iter().enumerate() {
        if let Some(edges) = face_edges(points, face) {
            for edge in edges {
                let slot = first.entry(pack(ordered(edge))).or_insert([i as u32, 0, 0]);
                slot[1] += 1;
                if slot[0] != i as u32 && sets.union(slot[0], i as u32) {
                    count -= 1;
                }
            }
        }
    }
    // Closed exact shells have no seam to reconcile. In particular a
    // plain cut through many separate boxes needs no rational line keys.
    if count > 1 && first.values().any(|slot| slot[1] != 2) {
        join_overlaps(&mut sets, first);
    }
    if count <= 1 {
        return vec![faces.to_vec(); count];
    }
    let mut groups = Vec::<Vec<[u32; 3]>>::new();
    let mut slots = vec![u32::MAX; faces.len()];
    for (i, face) in faces.iter().enumerate() {
        let root = sets.find(i as u32) as usize;
        if slots[root] == u32::MAX {
            slots[root] = groups.len() as u32;
            groups.push(Vec::new());
        }
        groups[slots[root] as usize].push(*face);
    }
    groups
}

pub(super) struct Part {
    pub indices: Vec<u32>,
    pub open: bool,
}

fn leaf_edges<'a>(key: &'a Packed, tag: u32, chains: &'a [Vec<Packed>]) -> &'a [Packed] {
    if tag & SPLIT_BIT != 0 {
        &chains[(tag & !SPLIT_BIT) as usize]
    } else {
        std::slice::from_ref(key)
    }
}

/// Peel each free face once. Only then connect the remaining faces, so a
/// sheet touching two solids cannot couple their closure decisions.
#[inline(never)]
pub(super) fn parts(points: &[[f32; 3]], faces: &[[u32; 3]]) -> Option<Vec<Part>> {
    let mut uses: EdgeMap =
        FxHashMap::with_capacity_and_hasher(faces.len() * 3 / 2, Default::default());
    for (i, face) in faces.iter().enumerate() {
        if let Some(edges) = face_edges(points, face) {
            for edge in edges {
                let slot = uses.entry(pack(ordered(edge))).or_default();
                slot[0] += 1;
                slot[1] ^= i as u32;
            }
        }
    }
    // A split only adds uses to its pieces. Without a free edge nothing
    // peels, and the whole component stays one part without any line keys.
    if uses.values().all(|u| u[0] != 1) {
        return Some(vec![Part {
            indices: faces.as_flattened().to_vec(),
            open: false,
        }]);
    }
    let split_pairs = subdivisions(&uses)?;
    let mut chains: Vec<Vec<Packed>> = Vec::with_capacity(split_pairs.len());
    for (long, chain) in split_pairs {
        let orig = uses.get_mut(&long)?;
        let (orig_count, orig_owner) = (orig[0], orig[1]);
        *orig = [0, 0, SPLIT_BIT | (chains.len() as u32)];
        for &edge in &chain {
            let piece = uses.entry(edge).or_default();
            piece[0] += orig_count;
            piece[1] ^= orig_owner;
        }
        chains.push(chain);
    }
    // A fin and an open shell can both peel. Remember the attachment
    // before peeling erases its third incidence.
    let mut rim = Vec::new();
    for u in uses.values_mut() {
        if u[2] & SPLIT_BIT != 0 {
            continue;
        }
        if u[0] > 2 {
            u[2] = 1;
        } else if u[0] == 1 {
            rim.push(u[1] as usize);
        }
    }
    let mut peeled = vec![false; faces.len()];
    while let Some(i) = rim.pop() {
        if peeled[i] {
            continue;
        }
        peeled[i] = true;
        for edge in face_edges(points, &faces[i]).expect("rim face") {
            let key = pack(ordered(edge));
            for k in leaf_edges(&key, uses[&key][2], &chains) {
                let usage = uses.get_mut(k).expect("counted edge");
                usage[0] -= 1;
                usage[1] ^= i as u32;
                if usage[0] == 1 {
                    rim.push(usage[1] as usize);
                }
            }
        }
    }
    for u in uses.values_mut() {
        if u[2] & SPLIT_BIT == 0 {
            u[0] = u32::MAX;
            u[1] = u32::MAX;
        }
    }
    let mut sets = UnionFind::new(faces.len());
    for (i, face) in faces.iter().enumerate() {
        let Some(edges) = face_edges(points, face) else {
            continue;
        };
        let is_peeled = peeled[i];
        for edge in edges {
            let key = pack(ordered(edge));
            for k in leaf_edges(&key, uses[&key][2], &chains) {
                let entry = uses.get_mut(k).expect("counted edge");
                if is_peeled && entry[2] != 0 {
                    continue;
                }
                let slot = &mut entry[usize::from(is_peeled)];
                if *slot == u32::MAX {
                    *slot = i as u32;
                } else {
                    sets.union(*slot, i as u32);
                }
            }
        }
    }
    let mut parts = Vec::<Part>::new();
    let mut slots = vec![u32::MAX; faces.len()];
    for (i, face) in faces.iter().enumerate() {
        let root = sets.find(i as u32) as usize;
        if slots[root] == u32::MAX {
            slots[root] = parts.len() as u32;
            parts.push(Part {
                indices: Vec::new(),
                open: peeled[i],
            });
        }
        parts[slots[root] as usize].indices.extend_from_slice(face);
    }
    Some(parts)
}

#[cfg(test)]
#[path = "half_space_topology_tests.rs"]
mod tests;
