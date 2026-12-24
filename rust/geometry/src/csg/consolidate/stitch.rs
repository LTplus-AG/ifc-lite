// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Close what the merge left open along straight edges (#14833).
//!
//! Two merged faces can keep different points of the edge they share: one long
//! edge then lies against several short ones. Every point of an open edge that
//! lies on another open edge splits the triangle there, at its exact position, so
//! both faces run through the same points. The result is kept only if it is
//! closed, and only a cut that was closed before the merge is repaired.

use super::conform::CONFORM_TOL;
use crate::exact_topology::strict_closed_mesh;
use crate::mesh::Mesh;
use rustc_hash::FxHashMap;

type Key = [u32; 3];

fn key(mesh: &Mesh, i: u32) -> Key {
    let at = i as usize * 3;
    [0, 1, 2].map(|k| (mesh.positions[at + k] + 0.0).to_bits())
}

fn point(key: Key) -> [f64; 3] {
    key.map(|bits| f64::from(f32::from_bits(bits)))
}

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// Repair `output`, the merge of the cut `raw`, if `raw` was closed and it is not.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn close_split_edges(raw: &Mesh, output: &mut Mesh) {
    if strict_closed_mesh(output) || !strict_closed_mesh(raw) {
        return;
    }
    if let Some(closed) = stitched(output).filter(strict_closed_mesh) {
        *output = closed;
    }
}

/// `mesh` with every open edge split at the open points on it.
fn stitched(mesh: &Mesh) -> Option<Mesh> {
    let mut uses = FxHashMap::<(Key, Key), i32>::default();
    for t in mesh.indices.chunks_exact(3) {
        let k = [t[0], t[1], t[2]].map(|i| key(mesh, i));
        for (a, b) in [(k[0], k[1]), (k[1], k[2]), (k[2], k[0])] {
            let (edge, way) = if a < b { ((a, b), 1) } else { ((b, a), -1) };
            *uses.entry(edge).or_default() += way;
        }
    }
    let open = |a: Key, b: Key| uses[&if a < b { (a, b) } else { (b, a) }] != 0;
    let mut points: Vec<Key> =
        uses.iter().filter(|(_, n)| **n != 0).flat_map(|(&(a, b), _)| [a, b]).collect();
    points.sort_unstable();
    points.dedup();

    let mut out = Mesh { positions: mesh.positions.clone(), normals: mesh.normals.clone(), ..mesh.clone() };
    out.indices.clear();
    out.plane_tags = None;
    for t in mesh.indices.chunks_exact(3) {
        let k = [t[0], t[1], t[2]].map(|i| key(mesh, i));
        let mut ring: Vec<u32> = Vec::with_capacity(3);
        for side in 0..3 {
            ring.push(t[side]);
            let (a, b) = (k[side], k[(side + 1) % 3]);
            if a == b || !open(a, b) {
                continue;
            }
            for (_, p) in on_edge(a, b, &points) {
                let at = t[side] as usize * 3;
                let vertex = out.vertex_count() as u32;
                out.positions.extend(p.map(f32::from_bits));
                let normal = [0, 1, 2].map(|c| mesh.normals[at + c]);
                out.normals.extend(normal);
                ring.push(vertex);
            }
        }
        fan(&mut out, &ring);
    }
    Some(out)
}

/// The points strictly between `a` and `b`, in order along the edge.
fn on_edge(a: Key, b: Key, points: &[Key]) -> Vec<(f64, Key)> {
    let (pa, along) = (point(a), sub(point(b), point(a)));
    let length2 = dot(along, along);
    let mut hits: Vec<(f64, Key)> = points
        .iter()
        .filter(|&&p| p != a && p != b)
        .filter_map(|&p| {
            let d = sub(point(p), pa);
            let t = dot(d, along) / length2;
            let off = cross(d, along);
            (t > 0.0 && t < 1.0 && dot(off, off) <= CONFORM_TOL * CONFORM_TOL * length2).then_some((t, p))
        })
        .collect();
    hits.sort_by(|x, y| x.0.total_cmp(&y.0).then(x.1.cmp(&y.1)));
    hits
}

/// Triangulate a split triangle from the corner whose flattest triangle is best.
fn fan(out: &mut Mesh, ring: &[u32]) {
    let n = ring.len();
    let at = |i: usize| point(key(out, ring[i % n]));
    let flattest = |apex: usize| {
        (1..n - 1)
            .map(|o| {
                let c = cross(sub(at(apex + o), at(apex)), sub(at(apex + o + 1), at(apex)));
                dot(c, c)
            })
            .fold(f64::MAX, f64::min)
    };
    let mut best = (0, flattest(0));
    for apex in 1..if n > 3 { n } else { 1 } {
        let area = flattest(apex);
        if area > best.1 {
            best = (apex, area);
        }
    }
    for o in 1..n - 1 {
        out.indices.extend([ring[best.0], ring[(best.0 + o) % n], ring[(best.0 + o + 1) % n]]);
    }
}
