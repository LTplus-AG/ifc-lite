// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::{HashMap, HashSet};

use crate::types::{Face, Source};
use crate::vec3::{cross, sub};
pub(super) use crate::vec3::{dot, Vec3};

const RAY_EPSILON: f64 = 1e-5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Blocker {
    Ifc = 0,
    Building = 1,
    Terrain = 2,
}

type TriangleKey = [[u32; 3]; 3];

fn vertex_key(vertex: Vec3) -> [u32; 3] {
    vertex.map(|coordinate| {
        let rounded = coordinate as f32;
        if rounded == 0. {
            0
        } else {
            rounded.to_bits()
        }
    })
}

fn triangle_key(vertices: [Vec3; 3]) -> TriangleKey {
    let mut key = vertices.map(vertex_key);
    key.sort_unstable();
    key
}

// Reconstruct the gridded triangles once per face. A plane-distance test
// cannot distinguish nearby parallel surfaces belonging to the same entity.
pub(super) struct Receiver<'a> {
    face: &'a Face,
    triangles: HashMap<TriangleKey, usize>,
}

#[path = "receiver_edges.rs"]
mod receiver_edges;

type Edge = [[u32; 3]; 2];
type Counts = HashMap<TriangleKey, usize>;

// Orient every triangle consistently, independently of source winding. Only
// vertices within the rounding interval of the receiver plane are eligible.
fn surface_edges(key: TriangleKey, face: &Face) -> Option<[Edge; 3]> {
    let vertices = key.map(|v| v.map(|x| f64::from(f32::from_bits(x))));
    for vertex in vertices {
        let tolerance = (0..3).map(|i| (vertex[i] * face.normal[i]).abs()).sum::<f64>()
            * f64::from(f32::EPSILON) * 0.5;
        if dot(sub(vertex, face.origin), face.normal).abs() > tolerance + 1e-9 {
            return None;
        }
    }
    let [p, q, r] = vertices;
    let area = dot(cross(sub(q, p), sub(r, p)), face.normal);
    if area == 0. {
        return None;
    }
    let [a, mut b, mut c] = key;
    if area < 0. {
        std::mem::swap(&mut b, &mut c);
    }
    Some([[a,b], [b,c], [c,a]])
}

// Interior edges cancel. Peel source triangles from the unmatched receiver
// boundary until it closes, rejecting gaps, ambiguous edges and overlaps.
fn retessellated(face: &Face, expected: &Counts, source: &Counts) -> Option<Vec<TriangleKey>> {
    // A directed edge used twice means overlapping triangles. Refuse that
    // before cancelling, or the outcome would depend on visiting order and
    // so on absolute coordinates (#14048 S5C5).
    let mut edges = HashSet::new();
    for &key in expected.keys().filter(|k| !source.contains_key(*k)) {
        // Zero-area triangles add no boundary at source precision.
        if receiver_edges::collapsed(key) {
            continue;
        }
        for edge in surface_edges(key, face)? {
            if !edges.insert(edge) {
                return None;
            }
        }
    }
    let mut boundary: HashSet<Edge> =
        edges.iter().copied().filter(|&[a, b]| !edges.contains(&[b, a])).collect();
    receiver_edges::simplify(&mut boundary, face)?;
    let mut work = receiver_edges::sorted(&boundary);
    let mut owners = HashMap::new();
    let mut outgoing = HashMap::new();
    for key in receiver_edges::sorted(source.keys().filter(|k| !expected.contains_key(*k))) {
        if let Some(edges) = surface_edges(key, face) {
            for edge in edges {
                outgoing.entry(edge[0]).or_insert_with(Vec::new).push(edge[1]);
                owners.entry(edge).and_modify(|owner| *owner = None).or_insert(Some(key));
            }
        }
    }
    // Bound scans of high-valence vertices on malformed or ambiguous meshes.
    let mut budget = owners.len().saturating_mul(8);
    // Subdivide the entire boundary first so neighbouring segments cancel
    // even if peeling reaches them from the interior.
    while let Some(edge) = work.pop() {
        if !boundary.contains(&edge) { continue; }
        if !owners.contains_key(&edge) {
            // A source tessellation may subdivide a straight receiver edge.
            // Require a unique next vertex along the segment.
            let [a, b] = edge;
            let ends = outgoing.get(&a)?;
            budget = budget.checked_sub(ends.len())?;
            let mut splits = ends.iter().copied().filter(|&mid| receiver_edges::between(edge, mid));
            let mid = splits.next()?;
            if splits.next().is_some() { return None; }
            boundary.remove(&edge);
            for segment in [[mid,b], [a,mid]] {
                if !boundary.insert(segment) { return None; }
                work.push(segment);
            }
        }
    }
    let splits = receiver_edges::interior_splits(&mut owners, &outgoing, &mut budget)?;
    work.extend(receiver_edges::sorted(&boundary));
    let mut matched = HashSet::new();
    while let Some(edge) = work.pop() {
        if !boundary.contains(&edge) { continue; }
        let key = (*owners.get(&edge)?)?;
        if !matched.insert(key) { return None; }
        let edges = surface_edges(key, face)?;
        for &[a,b] in edges.iter().flat_map(|edge| {
            splits.get(edge).map_or(std::slice::from_ref(edge), Vec::as_slice)
        }) {
            if !boundary.remove(&[a,b]) {
                if !boundary.insert([b,a]) { return None; }
                work.push([b,a]);
            }
        }
    }
    Some(matched.into_iter().collect())
}

fn world(face: &Face, u: f64, v: f64) -> Vec3 {
    std::array::from_fn(|axis| face.origin[axis] + u * face.u[axis] + v * face.v[axis])
}

impl<'a> Receiver<'a> {
    pub fn new(face: &'a Face, scene: &TriangleBvh<'_>) -> Self {
        let mut triangles = Counts::new();
        for uv in face.triangles.chunks_exact(6) {
            let vertices = std::array::from_fn(|i| world(face, uv[2 * i], uv[2 * i + 1]));
            *triangles.entry(triangle_key(vertices)).or_default() += 1;
        }
        if let Some(source) = scene.occurrences.get(&(face.model.as_str(), face.id)) {
            if triangles.keys().any(|key| !source.contains_key(key)) {
                if let Some(keys) = retessellated(face, &triangles, source) {
                    triangles.extend(keys.into_iter().map(|key| (key, 1)));
                }
            }
        }
        Self { face, triangles }
    }
}

#[derive(Clone, Copy)]
pub(super) struct Origin<'a> {
    pub point: Vec3,
    pub receiver: &'a Receiver<'a>,
}

struct Triangle<'a> {
    source: &'a Source,
    vertices: [Vec3; 3],
    blocker: Blocker,
    occurrence: usize,
}

impl Triangle<'_> {
    fn on_receiver(&self, receiver: &Receiver<'_>) -> bool {
        self.source.receiver
            && self.source.id == receiver.face.id
            && self.source.model == receiver.face.model
            && receiver.triangles.get(&triangle_key(self.vertices))
                .is_some_and(|count| self.occurrence <= *count)
    }

    fn distance(&self, origin: Vec3, direction: Vec3) -> Option<f64> {
        let [a, b, c] = self.vertices;
        let e = sub(b, a);
        let f = sub(c, a);
        let p = cross(direction, f);
        let det = dot(e, p);
        if det == 0.0 {
            return None;
        }
        let t = sub(origin, a);
        let u = dot(t, p) / det;
        if !(0.0..=1.0).contains(&u) {
            return None;
        }
        let q = cross(t, e);
        let v = dot(direction, q) / det;
        let distance = dot(f, q) / det;
        (v >= 0.0 && u + v <= 1.0 && distance > RAY_EPSILON).then_some(distance)
    }
}

struct Node {
    low: Vec3,
    high: Vec3,
    start: usize,
    end: usize,
    children: Option<Box<[Node; 2]>>,
}

impl Node {
    fn build(triangles: &mut [Triangle], start: usize) -> Self {
        let mut low = [f64::INFINITY; 3];
        let mut high = [f64::NEG_INFINITY; 3];
        for triangle in triangles.iter() {
            for vertex in triangle.vertices {
                for axis in 0..3 {
                    low[axis] = low[axis].min(vertex[axis]);
                    high[axis] = high[axis].max(vertex[axis]);
                }
            }
        }
        let end = start + triangles.len();
        let children = if triangles.len() > 8 {
            let mut axis = 0;
            for candidate in 1..3 {
                if high[candidate] - low[candidate] > high[axis] - low[axis] {
                    axis = candidate;
                }
            }
            let midpoint = (low[axis] + high[axis]) / 2.0;
            let mut left = 0;
            let mut right = triangles.len();
            while left < right {
                let [a, b, c] = triangles[left].vertices;
                if (a[axis] + b[axis] + c[axis]) / 3.0 < midpoint {
                    left += 1;
                } else {
                    right -= 1;
                    triangles.swap(left, right);
                }
            }
            let minimum = triangles.len() / 8;
            let split = if left < minimum || triangles.len() - left < minimum {
                triangles.len() / 2
            } else {
                left
            };
            let (left, right) = triangles.split_at_mut(split);
            Some(Box::new([
                Self::build(left, start),
                Self::build(right, start + split),
            ]))
        } else {
            None
        };
        Self {
            low,
            high,
            start,
            end,
            children,
        }
    }

    fn entry(&self, origin: Vec3, direction: Vec3, limit: f64) -> Option<f64> {
        let mut enter = RAY_EPSILON;
        let mut exit = limit;
        for axis in 0..3 {
            let o = origin[axis];
            let d = direction[axis];
            if d == 0.0 {
                if o < self.low[axis] || o > self.high[axis] {
                    return None;
                }
                continue;
            }
            let a = (self.low[axis] - o) / d;
            let b = (self.high[axis] - o) / d;
            enter = enter.max(a.min(b));
            exit = exit.min(a.max(b));
            if enter > exit {
                return None;
            }
        }
        Some(enter)
    }

    fn search(
        &self,
        triangles: &[Triangle],
        origin: Origin<'_>,
        direction: Vec3,
        best: &mut (f64, Option<Blocker>),
    ) {
        if let Some(children) = &self.children {
            let left = children[0].entry(origin.point, direction, best.0);
            let right = children[1].entry(origin.point, direction, best.0);
            let mut ordered = [(left, &children[0]), (right, &children[1])];
            if right.unwrap_or(f64::INFINITY) < left.unwrap_or(f64::INFINITY) {
                ordered.swap(0, 1);
            }
            for (entry, child) in ordered {
                if entry.is_some_and(|distance| distance < best.0) {
                    child.search(triangles, origin, direction, best);
                }
            }
        } else {
            for triangle in &triangles[self.start..self.end] {
                if let Some(distance) = triangle.distance(origin.point, direction) {
                    if distance < best.0 && !triangle.on_receiver(origin.receiver) {
                        *best = (distance, Some(triangle.blocker));
                    }
                }
            }
        }
    }
}

pub(super) struct TriangleBvh<'a> {
    triangles: Vec<Triangle<'a>>,
    root: Option<Node>,
    occurrences: HashMap<(&'a str, u32), Counts>,
}

impl<'a> TriangleBvh<'a> {
    pub(super) fn new(sources: &'a [Source]) -> Result<Self, String> {
        let mut triangles = Vec::new();
        // Distinct surfaces can coincide at source precision. Exempt at most
        // the number of occurrences reconstructed from the receiving face.
        let mut occurrences = HashMap::new();
        for source in sources {
            if source.triangles.len() % 9 != 0 || source.triangles.iter().any(|v| !v.is_finite()) {
                return Err(format!("Invalid solar source geometry for {}", source.id));
            }
            let blocker = match source.model.as_str() {
                "@osm" => Blocker::Building,
                "@terrain" => Blocker::Terrain,
                _ => Blocker::Ifc,
            };
            for coords in source.triangles.chunks_exact(9) {
                let vertices = std::array::from_fn(|i| {
                    std::array::from_fn(|axis| f64::from(coords[i * 3 + axis]))
                });
                let occurrence = if source.receiver {
                    let key = (source.model.as_str(), source.id);
                    let count = occurrences.entry(key).or_insert_with(Counts::new).entry(triangle_key(vertices)).or_insert(0);
                    *count += 1;
                    *count
                } else {
                    0
                };
                triangles.push(Triangle { vertices, source, blocker, occurrence });
            }
        }
        let root = (!triangles.is_empty()).then(|| Node::build(&mut triangles, 0));
        Ok(Self { triangles, root, occurrences })
    }

    pub(super) fn nearest(&self, origin: Origin<'_>, direction: Vec3) -> Option<(f64, Blocker)> {
        let root = self.root.as_ref()?;
        let mut best = (f64::INFINITY, None);
        root.entry(origin.point, direction, best.0)?;
        root.search(&self.triangles, origin, direction, &mut best);
        best.1.map(|hit| (best.0, hit))
    }
}
