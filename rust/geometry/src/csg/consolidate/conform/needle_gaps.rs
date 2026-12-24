// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Put back a dropped needle where dropping it left a gap.
//!
//! `emit_region` drops a needle whose short edge lies on a ring, because the two
//! rim vertices there are near-duplicates and the neighbours close the seam
//! without it. That holds only while no neighbour keeps the short edge. On a long
//! steel member the edge can be a real piece of a cut's rim, 0.45 mm long: the cut
//! face keeps both of its ends, and dropping the needle leaves a gap as long as
//! the member.
//!
//! No width tells the two apart (see `tri_is_needle`), but the finished mesh does:
//! the gap is there when each edge of the needle is open, and three open edges in
//! a ring have one triangle that closes them. That triangle comes from the cut
//! face's own triangulation, so it covers no opening.
//!
//! Not covered: a needle that never went through a region (`emit_triangle` drops
//! it: one alone on its plane, which is what removes the #1007 flap, or any on a
//! plane whose 2D union came back empty), a neighbour that splits one of the long
//! edges, rim vertices the ring weld already merged, and a short edge within
//! `Corners::reach`.

use crate::csg::consolidate::supported_cells;
use crate::mesh::Mesh;
use crate::mesh_check::{Degenerate, EdgeLedger, Key3, VertexKey};
use nalgebra::{Point3, Vector3};
use rustc_hash::FxHashSet;
use std::cmp::Ordering;

/// A dropped triangle and the normal of its face.
pub(in crate::csg::consolidate) type Needle = ([Point3<f64>; 3], Vector3<f64>);

/// Append the needles of `dropped` whose every edge is then used exactly once each
/// way, by `output` or by another needle that goes back. Every other needle stays
/// out, so this closes edges and never puts a third triangle on one.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(in crate::csg::consolidate) fn close_needle_gaps(output: &mut Mesh, dropped: &[Needle]) {
    if dropped.is_empty() {
        return;
    }
    let corners = Corners::new(dropped);
    // Two consolidations of one input can drop the same needle: take it once. A
    // needle whose corners meet within reach is a double point, not a gap.
    let mut seen = FxHashSet::<Key3>::default();
    let mut needles: Vec<([u32; 3], &Needle)> = Vec::new();
    for needle in dropped {
        let [Some(a), Some(b), Some(c)] = needle.0.map(|p| corners.find(single(&p))) else { continue };
        let ids = if a < b && a < c { [a, b, c] } else if b < c { [b, c, a] } else { [c, a, b] };
        if a != b && b != c && c != a && seen.insert(ids.map(i64::from)) {
            needles.push((ids, needle));
        }
    }
    // The triangles that can have an edge between two of the corners. A vertex on
    // no corner gets an id past them, which no needle edge asks for.
    let mut nearby: Vec<u32> = Vec::new();
    for t in output.indices.chunks_exact(3) {
        let ids = [t[0], t[1], t[2]].map(|i| {
            let at = i as usize * 3;
            corners
                .find([output.positions[at], output.positions[at + 1], output.positions[at + 2]])
                .unwrap_or(corners.points.len() as u32 + i)
        });
        if ids.iter().filter(|&&id| (id as usize) < corners.points.len()).count() > 1 {
            nearby.extend(ids);
        }
    }
    let edges_of = |ids: &[u32]| EdgeLedger::build_raw(&[], ids, VertexKey::Index, Degenerate::SkipTriangle);
    let needle_edges = |needles: &[([u32; 3], &Needle)]| {
        edges_of(&needles.iter().flat_map(|(ids, _)| *ids).collect::<Vec<u32>>())
    };
    // The mesh stays as it is while needles are left out, so only theirs are recounted.
    let (mut around, mut own) = (edges_of(&nearby), needle_edges(&needles));
    // First without the needles that would leave an edge open, so none of them
    // stands in the way of a good one; then without any that crowds an edge.
    // Each round drops all it finds at once: the order of `dropped` is no input.
    let rules: [fn((u32, u32)) -> bool; 2] = [|(_, back)| back > 0, |uses| uses == (1, 1)];
    for fits in rules {
        loop {
            let before = needles.len();
            needles.retain(|(ids, _)| {
                sides(ids).iter().all(|&(a, b)| {
                    let (mesh, needle) = (around.directed_uses(a, b), own.directed_uses(a, b));
                    fits((mesh.0 + needle.0, mesh.1 + needle.1))
                })
            });
            if needles.len() == before {
                break;
            }
            own = needle_edges(&needles);
        }
    }
    // Needles that only close each other are a loose sheet, not a gap in the mesh.
    // One that goes back is part of the mesh around the next.
    let mut found = true;
    while found {
        found = false;
        needles.retain(|&(ids, (v, normal))| {
            let joined = sides(&ids).iter().any(|&(a, b)| around.directed_uses(b, a).0 > 0);
            if joined {
                for (a, b) in sides(&ids) {
                    around.record_edge(a, b);
                }
                supported_cells::append(output, v, normal);
                output.plane_tags = None; // one per triangle
                found = true;
            }
            !joined
        });
    }
}

/// The directed edges of a triangle as ledger keys.
fn sides(ids: &[u32; 3]) -> [(Key3, Key3); 3] {
    let [a, b, c] = ids.map(|i| [i64::from(i), 0, 0]);
    [(a, b), (b, c), (c, a)]
}

fn single(p: &Point3<f64>) -> [f32; 3] {
    [p.x as f32, p.y as f32, p.z as f32]
}

/// Sort by the coordinates in the order of `axes`. One function for both orders, so
/// the engine carries one sort.
fn sort_along(points: &mut [(u32, [f32; 3])], axes: [usize; 3]) {
    points.sort_unstable_by(|(_, a), (_, b)| {
        axes.iter().map(|&k| a[k].total_cmp(&b[k])).find(|o| o.is_ne()).unwrap_or(Ordering::Equal)
    });
}

/// The needles' corners. Two buckets lift one corner from their own bases, so it
/// can differ by a few f32 steps between them.
struct Corners {
    /// Each point once, with its rank by x, y and z as its id, sorted along `axis`.
    points: Vec<(u32, [f32; 3])>,
    /// Where the points spread most. On a wall at constant x, x tells none apart.
    axis: usize,
    /// 2^-21 of the largest coordinate, which is 4 to 8 of its f32 steps.
    reach: f32,
}

impl Corners {
    fn new(needles: &[Needle]) -> Self {
        let mut points: Vec<(u32, [f32; 3])> =
            needles.iter().flat_map(|(v, _)| v.iter().map(|p| (0, single(p)))).collect();
        sort_along(&mut points, [0, 1, 2]);
        points.dedup_by_key(|(_, p)| *p);
        for (rank, (id, _)) in (0..).zip(&mut points) {
            *id = rank;
        }
        let largest = points.iter().flat_map(|(_, p)| p).fold(0.0f32, |m, v| m.max(v.abs()));
        let spread = [0usize, 1, 2].map(|k| {
            let along = points.iter().map(|(_, p)| p[k]);
            along.clone().fold(f32::MIN, f32::max) - along.fold(f32::MAX, f32::min)
        });
        let axis = (1..3).fold(0usize, |widest, k| if spread[k] > spread[widest] { k } else { widest });
        sort_along(&mut points, [axis, (axis + 1) % 3, (axis + 2) % 3]);
        Self { points, axis, reach: largest * (1.0 / 2_097_152.0) }
    }

    /// The lowest id within reach of `p` along every axis.
    fn find(&self, p: [f32; 3]) -> Option<u32> {
        let (axis, reach) = (self.axis, self.reach);
        let first = self.points.partition_point(|(_, q)| q[axis] < p[axis] - reach);
        self.points[first..]
            .iter()
            .take_while(|(_, q)| q[axis] <= p[axis] + reach)
            .filter(|(_, q)| (0..3).all(|k| (q[k] - p[k]).abs() <= reach))
            .map(|&(id, _)| id)
            .min()
    }
}

#[cfg(test)]
#[path = "needle_gaps_tests.rs"]
mod tests;
