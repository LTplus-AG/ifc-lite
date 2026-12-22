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
//! No width tells the two apart (see `tri_is_needle`), but the emitted mesh does:
//! a needle belongs to the surface when each of its edges finds an open twin.
//! It lies in the plane of its own region, so putting it back never adds a flap.

use super::{emit::dropped_needles, PlanBucket};
use crate::mesh::Mesh;
use nalgebra::{Point3, Vector3};
use rustc_hash::FxHashMap;

type Needle = ([Point3<f64>; 3], Vector3<f64>);

pub(in crate::csg::consolidate) fn close_needle_gaps(output: &mut Mesh, plans: &[PlanBucket]) {
    let dropped = dropped_needles(plans);
    if !dropped.is_empty() {
        put_back(output, &dropped);
    }
}

/// Append the needles of `dropped` whose every edge is then used exactly once each
/// way, in `output` or among themselves. Every other needle stays out, so this
/// closes edges and never adds a third triangle to one.
fn put_back(output: &mut Mesh, dropped: &[Needle]) {
    let corners = Corners::new(dropped);
    // Uses of each edge between two needle corners, one count per direction.
    let mut uses: FxHashMap<(usize, usize), [i32; 2]> = FxHashMap::default();
    let mut count = |ids: [Option<usize>; 3], change: i32| {
        let mut paired = true;
        for (a, b) in [(ids[0], ids[1]), (ids[1], ids[2]), (ids[2], ids[0])] {
            let (Some(a), Some(b)) = (a, b) else {
                paired = false;
                continue;
            };
            let edge = uses.entry((a.min(b), a.max(b))).or_default();
            edge[usize::from(a > b)] += change;
            paired &= a != b && *edge == [1, 1];
        }
        paired
    };
    for t in output.indices.chunks_exact(3) {
        let ids = [t[0], t[1], t[2]].map(|i| {
            let i = i as usize * 3;
            corners.find([output.positions[i], output.positions[i + 1], output.positions[i + 2]])
        });
        count(ids, 1);
    }
    let ids: Vec<_> = dropped.iter().map(|(v, _)| v.map(|p| corners.find(single(&p)))).collect();
    let mut kept = vec![true; dropped.len()];
    for &needle in &ids {
        count(needle, 1);
    }
    // Taking one out can open the edge it shared with another, so repeat.
    let mut changed = true;
    while changed {
        changed = false;
        for (needle, kept) in ids.iter().zip(&mut kept) {
            if *kept && !count(*needle, 0) {
                count(*needle, -1);
                *kept = false;
                changed = true;
            }
        }
    }
    for ((v, normal), _) in dropped.iter().zip(&kept).filter(|&(_, &kept)| kept) {
        let base = output.vertex_count() as u32;
        for p in v {
            output.add_vertex(*p, *normal);
        }
        output.add_triangle(base, base + 1, base + 2);
    }
}

fn single(p: &Point3<f64>) -> [f32; 3] {
    [p.x as f32, p.y as f32, p.z as f32]
}

/// The needles' corners by x. Two buckets lift one corner from their own bases,
/// so it can differ by a few f32 steps between them.
struct Corners {
    points: Vec<[f32; 3]>,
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
    fn find(&self, p: [f32; 3]) -> Option<usize> {
        let first = self.points.partition_point(|q| q[0] < p[0] - self.reach);
        (first..self.points.len())
            .take_while(|&i| self.points[i][0] <= p[0] + self.reach)
            .find(|&i| (0..3).all(|k| (self.points[i][k] - p[k]).abs() <= self.reach))
    }
}

#[cfg(test)]
#[path = "needle_gaps_tests.rs"]
mod tests;
