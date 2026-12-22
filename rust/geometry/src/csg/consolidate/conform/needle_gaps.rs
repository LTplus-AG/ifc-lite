// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Put back a dropped needle where dropping it left a gap.
//!
//! `emit_region` drops a needle whose short edge lies on a ring, because the two
//! rim vertices there are near-duplicates and the neighbours close the seam
//! without it. That holds only while no neighbour keeps the short edge. On a
//! steel beam cut at a slope the edge is a real 0.45 mm piece of the cut's rim:
//! the cut face keeps both of its ends, and dropping the needle leaves a gap
//! 0.45 mm wide and 4.45 m long in the flange.
//!
//! No width tells the two apart (see `tri_is_needle`), but the finished mesh does:
//! the gap is there when each edge of the needle is open, and three open edges in
//! a ring have one triangle that closes them. That triangle comes from the cut
//! face's own triangulation, so it covers no opening.
//!
//! Not covered: a needle that is alone on its plane (`emit_triangle` drops it,
//! which is what removes the #1007 flap), a neighbour that splits one of the long
//! edges, and rim vertices the ring weld already merged.

use crate::csg::consolidate::supported_cells;
use crate::mesh::Mesh;
use crate::mesh_check::{Degenerate, EdgeLedger, Key3, VertexKey};
use nalgebra::{Point3, Vector3};
use rustc_hash::FxHashSet;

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
    let mut seen = FxHashSet::default();
    let mut needles: Vec<([u32; 3], &Needle)> = Vec::new();
    for needle in dropped {
        let [Some(a), Some(b), Some(c)] = needle.0.map(|p| corners.find(single(&p))) else { continue };
        let ids = if a < b && a < c { [a, b, c] } else if b < c { [b, c, a] } else { [c, a, b] };
        if a != b && b != c && c != a && seen.insert(ids) {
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
    let edges_with = |needles: &[([u32; 3], &Needle)]| {
        let mut soup = nearby.clone();
        soup.extend(needles.iter().flat_map(|(ids, _)| ids));
        EdgeLedger::build_raw(&[], &soup, VertexKey::Index, Degenerate::SkipTriangle)
    };
    // First without the needles that would leave an edge open, so none of them
    // stands in the way of a good one; then without any that crowds an edge.
    // Each round drops all it finds at once: the order of `dropped` is no input.
    let rules: [fn((u32, u32)) -> bool; 2] = [|(_, back)| back > 0, |uses| uses == (1, 1)];
    for fits in rules {
        loop {
            let (edges, before) = (edges_with(&needles), needles.len());
            needles.retain(|(ids, _)| sides(ids).iter().all(|&(a, b)| fits(edges.directed_uses(a, b))));
            if needles.len() == before {
                break;
            }
        }
    }
    // Needles that only close each other are a loose sheet, not a gap in the mesh.
    let edges = edges_with(&[]);
    let mut held: FxHashSet<(Key3, Key3)> = FxHashSet::default();
    let mut found = true;
    while found {
        found = false;
        needles.retain(|&(ids, (v, normal))| {
            let joined = sides(&ids)
                .iter()
                .any(|&(a, b)| edges.directed_uses(b, a).0 > 0 || held.contains(&(b, a)));
            if joined {
                held.extend(sides(&ids));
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

/// The needles' corners by x. Two buckets lift one corner from their own bases,
/// so it can differ by a few f32 steps between them.
struct Corners {
    points: Vec<[f32; 3]>,
    /// 2^-21 of the largest coordinate, which is 4 to 8 of its f32 steps.
    reach: f32,
}

impl Corners {
    fn new(needles: &[Needle]) -> Self {
        let mut points: Vec<[f32; 3]> = needles.iter().flat_map(|(v, _)| v.iter().map(single)).collect();
        points.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])).then(a[2].total_cmp(&b[2])));
        let largest = points.iter().flatten().fold(0.0f32, |m, v| m.max(v.abs()));
        Self { points, reach: largest * (1.0 / 2_097_152.0) }
    }

    /// The first corner within reach of `p` along every axis.
    fn find(&self, p: [f32; 3]) -> Option<u32> {
        let first = self.points.partition_point(|q| q[0] < p[0] - self.reach);
        (first..self.points.len())
            .take_while(|&i| self.points[i][0] <= p[0] + self.reach)
            .find(|&i| (0..3).all(|k| (self.points[i][k] - p[k]).abs() <= self.reach))
            .map(|i| i as u32)
    }
}

#[cfg(test)]
#[path = "needle_gaps_tests.rs"]
mod tests;
