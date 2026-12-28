// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Separate free rims from the host at an own-face cut (#15161). Work on
//! geometric edges only. The triangles sent to the clipper never change.

use crate::mesh_check::{bits_zero_folded, Key3};
use crate::UnionFind;
use num_rational::BigRational;
use rustc_hash::FxHashMap;

type Edge = (Key3, Key3);

fn ordered((a, b): Edge) -> Edge {
    (a.min(b), a.max(b))
}

fn point(key: Key3) -> [f64; 3] {
    key.map(|bits| f64::from(f32::from_bits(bits as u32)))
}

// Use the first varying coordinate as the parameter. The other two are
// affine functions of it. Exact coefficients avoid both grid tolerances
// and platform-dependent choices of a representative edge.
#[derive(Eq, PartialEq, Hash)]
enum Line {
    Axis(usize, Key3),
    Sloped(usize, Box<[(BigRational, BigRational); 2]>),
}

fn line((a, b): Edge) -> Line {
    let axis = (0..3).find(|&i| a[i] != b[i]).expect("distinct endpoints");
    let other = [(axis + 1) % 3, (axis + 2) % 3];
    if other.iter().all(|&i| a[i] == b[i]) {
        let mut origin = a;
        origin[axis] = 0;
        return Line::Axis(axis, origin);
    }
    let exact = |k| point(k).map(|c| BigRational::from_float(c).expect("finite coordinate"));
    let (p, q) = (exact(a), exact(b));
    let span = &q[axis] - &p[axis];
    Line::Sloped(
        axis,
        Box::new(other.map(|i| {
            let slope = (&q[i] - &p[i]) / &span;
            let intercept = &p[i] - &slope * &p[axis];
            (slope, intercept)
        })),
    )
}

// Peeling can expose a seam whose long and short edges all started
// with two uses. Split every multi-edge line at all of its endpoints.
fn subdivisions(uses: &FxHashMap<Edge, Incidence>) -> Option<FxHashMap<Edge, Vec<Edge>>> {
    let mut lines = FxHashMap::<Line, Vec<Edge>>::default();
    for &edge in uses.keys() {
        lines.entry(line(edge)).or_default().push(edge);
    }
    let mut splits = FxHashMap::default();
    // Adversarial overlapping intervals can have quadratic incidence.
    // Reject this component before peeling if expansion is excessive.
    let mut budget = (uses.len() as u64).saturating_mul(16);
    for (key, group) in lines {
        if group.len() < 2 {
            continue;
        }
        let (Line::Axis(axis, _) | Line::Sloped(axis, _)) = key;
        let mut knots: Vec<_> = group.iter().flat_map(|&(a, b)| [a, b]).collect();
        let cmp = |a: &Key3, b: &Key3| point(*a)[axis].total_cmp(&point(*b)[axis]);
        knots.sort_unstable_by(cmp);
        knots.dedup();
        let index = |p: &Key3| {
            knots
                .binary_search_by(|k| cmp(k, p))
                .expect("edge endpoint")
        };
        for edge in group {
            let (i, j) = (index(&edge.0), index(&edge.1));
            let span = i.abs_diff(j);
            if span > 1 {
                budget =
                    budget.checked_sub((span as u64).checked_mul(uses[&edge].count as u64)?)?;
                let pieces = knots[i.min(j)..=i.max(j)]
                    .windows(2)
                    .map(|pair| ordered((pair[0], pair[1])))
                    .collect();
                splits.insert(edge, pieces);
            }
        }
    }
    Some(splits)
}

#[derive(Default)]
struct Incidence {
    count: usize,
    owner: usize,
}

impl Incidence {
    // XOR cancels peeled face IDs. At count one it identifies the survivor.
    fn add(&mut self, face: usize) {
        self.count += 1;
        self.owner ^= face;
    }
}

fn face_edges(points: &[[f32; 3]], face: &[u32; 3]) -> Option<[Edge; 3]> {
    let [a, b, c] = face.map(|i| bits_zero_folded(points[i as usize]));
    (a != b && b != c && c != a).then_some([(a, b), (b, c), (c, a)])
}

/// A thin covered host can be closed through subdivisions even when
/// the ordinary directed ledger has unmatched whole edges.
pub(super) fn balanced_seams(ledger: &crate::mesh_check::EdgeLedger) -> bool {
    // The change in signed coverage at every knot must be zero. Starting
    // outside the first interval at zero, this proves zero on every span.
    let mut events = FxHashMap::<Line, FxHashMap<Key3, i64>>::default();
    for (a, b, count) in ledger.unbalanced() {
        let knots = events.entry(line((a, b))).or_default();
        *knots.entry(a).or_default() += count;
        *knots.entry(b).or_default() -= count;
    }
    events
        .values()
        .all(|knots| knots.values().all(|&net| net == 0))
}

/// Match long edges against shorter neighbours before we charge the
/// subdivision budget. An interval sweep needs one entry per distinct
/// edge even when the number of overlapping pairs would be quadratic.
/// Touching only at an endpoint never joins two components.
fn join_overlaps(sets: &mut UnionFind, edges: FxHashMap<Edge, (u32, usize)>) {
    let mut lines = FxHashMap::<Line, Vec<(f64, f64, u32)>>::default();
    for (edge, (owner, _)) in edges {
        let key = line(edge);
        let (Line::Axis(axis, _) | Line::Sloped(axis, _)) = key;
        let (a, b) = (point(edge.0)[axis], point(edge.1)[axis]);
        lines
            .entry(key)
            .or_default()
            .push((a.min(b), a.max(b), owner));
    }
    // Only set membership escapes the sweep. Assign output slots in face order.
    for intervals in lines.values_mut() {
        if intervals.len() < 2 {
            continue;
        }
        intervals.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.2.cmp(&b.2)));
        let (_, mut end, mut active) = intervals[0];
        for &(lo, hi, owner) in &intervals[1..] {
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
pub(super) fn components(points: &[[f32; 3]], faces: &[[u32; 3]]) -> Vec<Vec<[u32; 3]>> {
    let mut sets = UnionFind::new(faces.len());
    let mut first = FxHashMap::default();
    let mut count = faces.len();
    for (i, face) in faces.iter().enumerate() {
        if let Some(edges) = face_edges(points, face) {
            for key in edges.map(ordered) {
                let (owner, uses) = first.entry(key).or_insert((i as u32, 0usize));
                *uses += 1;
                if sets.union(*owner, i as u32) {
                    count -= 1;
                }
            }
        }
    }
    // Closed exact shells have no seam to reconcile. In particular a
    // plain cut through many separate boxes needs no rational line keys.
    if count > 1 && first.values().any(|&(_, uses)| uses != 2) {
        join_overlaps(&mut sets, first);
    }
    let mut groups = Vec::<Vec<[u32; 3]>>::new();
    let mut slots = FxHashMap::default();
    for (i, face) in faces.iter().enumerate() {
        let slot = slots.entry(sets.find(i as u32)).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[*slot].push(*face);
    }
    groups
}

pub(super) struct Part {
    pub indices: Vec<u32>,
    pub open: bool,
}

/// Peel each free face once. Only then connect the remaining faces, so a
/// sheet touching two solids cannot couple their closure decisions.
pub(super) fn parts(points: &[[f32; 3]], faces: &[[u32; 3]]) -> Option<Vec<Part>> {
    let mut uses = FxHashMap::<Edge, Incidence>::default();
    for (i, face) in faces.iter().enumerate() {
        if let Some(edges) = face_edges(points, face) {
            for edge in edges {
                uses.entry(ordered(edge)).or_default().add(i);
            }
        }
    }
    let splits = subdivisions(&uses)?;
    for (long, chain) in &splits {
        let original = uses.remove(long)?;
        for &edge in chain {
            let piece = uses.entry(edge).or_default();
            piece.count += original.count;
            piece.owner ^= original.owner;
        }
    }
    // A fin and an open shell can both peel. Remember the attachment
    // before peeling erases its third incidence.
    let junctions: rustc_hash::FxHashSet<_> = uses
        .iter()
        .filter_map(|(&edge, u)| (u.count > 2).then_some(edge))
        .collect();
    let mut rim: Vec<_> = uses
        .values()
        .filter_map(|u| (u.count == 1).then_some(u.owner))
        .collect();
    let mut peeled = vec![false; faces.len()];
    while let Some(i) = rim.pop() {
        if peeled[i] {
            continue;
        }
        peeled[i] = true;
        for edge in face_edges(points, &faces[i])
            .expect("rim face")
            .map(ordered)
        {
            for key in splits
                .get(&edge)
                .map_or(std::slice::from_ref(&edge), Vec::as_slice)
            {
                let usage = uses.get_mut(key).expect("counted edge");
                usage.count -= 1;
                usage.owner ^= i;
                if usage.count == 1 {
                    rim.push(usage.owner);
                }
            }
        }
    }
    drop(uses);

    let mut sets = UnionFind::new(faces.len());
    let mut first = FxHashMap::default();
    for (i, face) in faces.iter().enumerate() {
        let Some(edges) = face_edges(points, face) else {
            continue;
        };
        for edge in edges.map(ordered) {
            for &key in splits
                .get(&edge)
                .map_or(std::slice::from_ref(&edge), Vec::as_slice)
            {
                if peeled[i] && junctions.contains(&key) {
                    continue;
                }
                let other = first.entry((key, peeled[i])).or_insert(i as u32);
                sets.union(*other, i as u32);
            }
        }
    }
    drop(first);
    let mut parts = Vec::<Part>::new();
    let mut slots = FxHashMap::default();
    for (i, face) in faces.iter().enumerate() {
        let slot = slots.entry(sets.find(i as u32)).or_insert_with(|| {
            parts.push(Part {
                indices: Vec::new(),
                open: peeled[i],
            });
            parts.len() - 1
        });
        parts[*slot].indices.extend_from_slice(face);
    }
    Some(parts)
}
